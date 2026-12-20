const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.PORT) || 8787;
const PORTAL = process.env.PORTAL === '1' || process.argv.includes('--portal');
const HOTSPOT_IP = process.env.HOTSPOT_IP || '192.168.137.1';
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');

const players = new Map(); // id -> { id, name, score, level, lastSeen }
const clients = new Set(); // SSE responses

const idOk = (s) => typeof s === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(s);
const cleanName = (n) =>
  String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20) || 'Игрок';
const autoCost = (level) => Math.round(15 * Math.pow(1.35, level));

function getPlayer(id, name) {
  let p = players.get(id);
  if (!p) {
    p = { id, name: cleanName(name), score: 0, level: 0 };
    players.set(id, p);
  } else if (name) {
    p.name = cleanName(name);
  }
  p.lastSeen = Date.now();
  return p;
}

function state() {
  const now = Date.now();
  const list = [...players.values()]
    .map((p) => ({
      id: p.id,
      name: p.name,
      score: Math.floor(p.score),
      level: p.level,
      income: p.level,
      online: now - p.lastSeen < 8000,
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return {
    players: list,
    total: list.reduce((s, p) => s + p.score, 0),
    online: list.filter((p) => p.online).length,
  };
}

function broadcast() {
  const msg = `data: ${JSON.stringify(state())}\n\n`;
  for (const res of clients) {
    try {
      res.write(msg);
    } catch {
      clients.delete(res);
    }
  }
}

setInterval(() => {
  for (const p of players.values()) p.score += p.level * 0.1;
  if (clients.size > 0) broadcast();
}, 100);

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function readIndex(res) {
  fs.readFile(path.join(PUBLIC, 'index.html'), (err, buf) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('index.html not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': buf.length,
    });
    res.end(buf);
  });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    readIndex(res);
    return;
  }

  if (req.method === 'GET' && p === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`data: ${JSON.stringify(state())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'POST' && p === '/api/join') {
    const body = await readJson(req);
    if (!idOk(body.id)) return sendJson(res, 400, { ok: false, error: 'Плохой id' });
    getPlayer(body.id, body.name);
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/click') {
    const body = await readJson(req);
    if (!idOk(body.id)) return sendJson(res, 400, { ok: false, error: 'Плохой id' });
    const combo = Math.max(1, Math.min(10, Math.floor(Number(body.combo) || 1)));
    const pl = getPlayer(body.id);
    pl.score += combo;
    broadcast();
    return sendJson(res, 200, { ok: true, combo, score: Math.floor(pl.score) });
  }

  if (req.method === 'POST' && p === '/api/buy') {
    const body = await readJson(req);
    if (!idOk(body.id)) return sendJson(res, 400, { ok: false, error: 'Плохой id' });
    const pl = getPlayer(body.id);
    const cost = autoCost(pl.level);
    if (pl.score < cost) return sendJson(res, 200, { ok: false, error: 'Не хватает очков', cost });
    pl.score -= cost;
    pl.level += 1;
    broadcast();
    return sendJson(res, 200, { ok: true, level: pl.level });
  }

  // Captive portal probe (Apple, Android, Windows, Firefox). Redirect to the game.
  if (PORTAL && (req.method === 'GET' || req.method === 'HEAD')) {
    const target = `http://${HOTSPOT_IP}/`;
    res.writeHead(302, {
      Location: target,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    res.end(req.method === 'HEAD' ? undefined : `<!doctype html><meta charset="utf-8"><title>Мегакликер</title><a href="${target}">Открыть игру</a>`);
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Не найдено' });
}

const httpServer = http.createServer((req, res) => {
  handler(req, res).catch((e) => {
    console.error('handler error', e);
    try { res.writeHead(500); res.end('error'); } catch {}
  });
});

// ---------- DNS hijack for the captive portal ----------
// Every name resolves to the hotspot IP, so any phone probe reaches our page.
function dnsReply(msg) {
  if (!msg || msg.length < 12) return null;
  let off = 12;
  while (off < msg.length) {
    const len = msg[off];
    if (len === 0) { off += 1; break; }
    if (len & 0xc0) { off += 2; break; }
    off += 1 + len;
  }
  if (off + 4 > msg.length) return null;
  const qtype = msg.readUInt16BE(off);
  const qend = off + 4;
  const rd = msg[2] & 0x01;

  const header = Buffer.alloc(12);
  msg.copy(header, 0, 0, 2); // transaction id
  header.writeUInt16BE(0x8080 | (rd ? 0x0100 : 0), 2); // QR + RA, RCODE 0
  header.writeUInt16BE(1, 4); // 1 question
  const question = msg.subarray(12, qend);
  const wantA = qtype === 1 || qtype === 255;

  if (!wantA) {
    header.writeUInt16BE(0, 6); // no answers for AAAA / others
    header.writeUInt16BE(0, 8);
    header.writeUInt16BE(0, 10);
    return Buffer.concat([header, question]);
  }

  header.writeUInt16BE(1, 6); // 1 answer
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  const ans = Buffer.alloc(16);
  ans.writeUInt16BE(0xc00c, 0); // pointer to question name
  ans.writeUInt16BE(1, 2); // type A
  ans.writeUInt16BE(1, 4); // class IN
  ans.writeUInt32BE(30, 6); // TTL 30s
  ans.writeUInt16BE(4, 10); // rdlength
  const parts = HOTSPOT_IP.split('.').map(Number);
  parts.forEach((n, i) => ans.writeUInt8(n & 0xff, 12 + i));

  return Buffer.concat([header, question, ans]);
}

function startDns(ip) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let tries = 0;
    sock.on('error', (e) => {
      tries += 1;
      if (tries === 1 || tries % 10 === 0) {
        console.error(`DNS ${ip}:53 ждёт точку доступа (${e.code}). Повторяю...`);
      }
      setTimeout(() => {
        try { sock.bind(53, ip); } catch {}
      }, 2000);
    });
    sock.on('message', (msg, rinfo) => {
      const reply = dnsReply(msg);
      if (reply) sock.send(reply, rinfo.port, rinfo.address, () => {});
    });
    sock.on('listening', () => {
      console.log(`DNS-перехват: ${ip}:53 -> все адреса ведут на ${ip}`);
      resolve(sock);
    });
    sock.bind(53, ip);
  });
}

// ---------- Start ----------
function listen(server, port, host, label) {
  return new Promise((resolve) => {
    const onErr = (e) => {
      console.error(`Не удалось открыть ${label} ${host}:${port}: ${e.code} ${e.message}`);
      resolve(false);
    };
    server.once('error', onErr);
    server.listen(port, host, () => {
      server.removeListener('error', onErr);
      console.log(`${label}: http://${host === '0.0.0.0' ? HOTSPOT_IP : host}:${port}`);
      resolve(true);
    });
  });
}

(async () => {
  try {
    fs.writeFileSync(path.join(os.tmpdir(), 'freebuff-clicker.pid'), String(process.pid));
  } catch {}

  if (PORTAL) {
    console.log('Мегакликер: режим точки доступа (captive portal)');
    await listen(httpServer, 80, '0.0.0.0', 'Игра для телефонов по Wi-Fi');
    const localServer = http.createServer((req, res) => {
      handler(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch {} });
    });
    await listen(localServer, PORT, '127.0.0.1', 'Игра на этом компьютере');
    startDns(HOTSPOT_IP); // keeps retrying until the hotspot is up
    console.log('Телефон: подключись к Wi-Fi MegaClicker (пароль clicker12345)');
    console.log('и открой http://' + HOTSPOT_IP + '/ , если окно входа не появилось само.');
  } else {
    await listen(httpServer, PORT, HOST, 'Игра');
    if (HOST === '0.0.0.0') {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const ni of list || []) {
          if (ni.family === 'IPv4' && !ni.internal) console.log(`  http://${ni.address}:${PORT}  (для друзей по Wi-Fi)`);
        }
      }
    }
  }
})();

#!/usr/bin/env bash
# Сборка APK без Gradle: aapt2 + javac + d8 + zipalign + apksigner.
set -euo pipefail

cd "$(dirname "$0")"

SDK="${ANDROID_SDK:-${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk}"
BT="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-37.0/android.jar"
OUT="build"
VERSION="1.0"
KS="megaclicker.keystore"
KS_PASS="megaclicker2026"
KS_ALIAS="megaclicker"
APK_NAME="MegaClicker-$VERSION.apk"

[ -f "$BT/aapt2.exe" ] || { echo "aapt2 not found in $BT"; exit 1; }
[ -f "$PLATFORM" ] || { echo "android.jar not found in $PLATFORM"; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex"

echo "[1/6] resources (aapt2 compile + link)"
"$BT/aapt2.exe" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2.exe" link \
  -o "$OUT/base.apk" \
  --manifest AndroidManifest.xml \
  -I "$PLATFORM" \
  --min-sdk-version 26 \
  --target-sdk-version 36 \
  --version-code 1 \
  --version-name "$VERSION" \
  -A assets \
  "$OUT/res.zip"

echo "[2/6] java (javac)"
javac -encoding UTF-8 --release 11 -classpath "$PLATFORM" -d "$OUT/classes" \
  $(find src -name '*.java')

echo "[3/6] dex (d8)"
java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
  --lib "$PLATFORM" --min-api 26 --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')

echo "[4/6] add classes.dex to apk"
jar --update --file "$OUT/base.apk" -C "$OUT/dex" classes.dex >/dev/null

echo "[5/6] zipalign"
"$BT/zipalign.exe" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"

echo "[6/6] sign"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -alias "$KS_ALIAS" -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -dname "CN=MegaClicker, OU=MegaClicker, O=MegaClicker, C=RU" >/dev/null 2>&1
fi
java -cp "$BT/lib/apksigner.jar" com.android.apksigner.ApkSignerTool sign \
  --ks "$KS" --ks-key-alias "$KS_ALIAS" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --out "$OUT/$APK_NAME" "$OUT/aligned.apk"

java -cp "$BT/lib/apksigner.jar" com.android.apksigner.ApkSignerTool verify --print-certs "$OUT/$APK_NAME" >/dev/null
echo "OK: android/build/$APK_NAME"
ls -lh "$OUT/$APK_NAME"

@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Turning on the Wi-Fi hotspot MegaClicker...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0hotspot.ps1" -Action start
set PORTAL=1
set NODE_OPTIONS=
node "%~dp0server.js"

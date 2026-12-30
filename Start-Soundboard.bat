@echo off
chcp 65001 >nul
title Discord Soundboard - Priprava
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
    echo [1/2] Prvni spusteni - instaluji knihovny...
    call npm.cmd install
)

if not exist "dist-web\index.html" (
    echo [2/2] Sestavuji rozhrani...
    call npm.cmd run build:web
)

REM Spusti Electron aplikaci samostatne a okamzite zavre toto okno terminalu!
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0"
exit

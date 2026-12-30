@echo off
chcp 65001 >nul
title Discord Soundboard + Herni Overlay
cd /d "%~dp0"

if not exist "node_modules" (
    echo [1/2] Prvni spusteni - instaluji knihovny...
    call npm.cmd install
)

if not exist "dist-web\index.html" (
    echo [2/2] Sestavuji rozhrani...
    call npm.cmd run build:web
)

echo Spoustim Discord Soundboard + Overlay...
call npm.cmd start

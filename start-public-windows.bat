@echo off
setlocal
cd /d "%~dp0"
title VELO public link
echo.
echo  VELO online downloader - share it with anyone while this PC is on
echo  ------------------------------------------------------------------
where cloudflared >nul 2>nul || (echo  Installing cloudflared... & winget install -e --id Cloudflare.cloudflared --accept-package-agreements --accept-source-agreements & echo. & echo  Installed. CLOSE this window and double-click this file again. & pause & exit /b 0)
echo  Starting the downloader in a second window...
start "VELO server" cmd /k "%~dp0start-windows.bat"
timeout /t 6 >nul
echo.
echo  Look for a line like  https://something-random.trycloudflare.com  below.
echo  That is your public address. Anyone can open it and paste links.
echo  It changes each time you start this. Close this window to stop sharing.
echo.
cloudflared tunnel --url http://localhost:8787
pause

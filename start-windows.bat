@echo off
setlocal
cd /d "%~dp0"
title VELO online downloader
echo.
echo  VELO online downloader
echo  ----------------------
echo %~dp0 | findstr /i "rartemp \\Temp\\ \\Zip" >nul && (
  echo  This folder is a temporary preview from your zip program.
  echo  Close this window, right-click the zip, choose "Extract All" ^(or "Extract to a folder"^),
  echo  open the extracted folder, and double-click start-windows.bat there.
  echo.
  pause
  exit /b 1
)
set INSTALLED=0
where node >nul 2>nul || (echo  Installing Node.js... & winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements & set INSTALLED=1)
where yt-dlp >nul 2>nul || (echo  Installing yt-dlp... & winget install -e --id yt-dlp.yt-dlp --accept-package-agreements --accept-source-agreements & set INSTALLED=1)
where ffmpeg >nul 2>nul || (echo  Installing ffmpeg... & winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements & set INSTALLED=1)
if "%INSTALLED%"=="1" (
  echo.
  echo  Tools were installed. CLOSE this window and double-click start-windows.bat again.
  echo  ^(Windows only sees new tools in a new window.^)
  echo.
  pause
  exit /b 0
)
echo  Everything found. Starting the server...
echo  Your browser opens http://localhost:8787/downloader.html
echo  Keep this window open while you use it. Press Ctrl+C to stop.
echo.
start "" "http://localhost:8787/downloader.html"
node server\server.js
pause

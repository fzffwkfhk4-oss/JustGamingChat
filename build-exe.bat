@echo off
cd /d "%~dp0"
title Make JustGamingChat.exe
echo.
echo  Making JustGamingChat.exe on this computer (no GitHub needed). This takes a few minutes.
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo  Node.js is not installed. Install the LTS version from https://nodejs.org , then double-click this file again.
  echo.
  pause
  exit /b 1
)
call npm install --omit=dev --no-audit --no-fund
call npx --yes @yao-pkg/pkg@latest server.js --targets node20-win-x64 --output JustGamingChat.exe
echo.
if exist JustGamingChat.exe (
  echo  DONE. JustGamingChat.exe is in this folder. Double-click it to start. You can copy it anywhere.
) else (
  echo  It did not work. Take a photo or copy the red text above and send it to me.
)
echo.
pause

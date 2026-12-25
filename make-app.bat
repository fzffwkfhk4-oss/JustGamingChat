@echo off
cd /d "%~dp0"
title Make the JustGamingChat app
rem The app builder needs permission to create links while it unpacks its tools: run this file as administrator.
net session >nul 2>&1
if errorlevel 1 (
  echo  Asking Windows for administrator permission, click Yes...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
set CSC_IDENTITY_AUTO_DISCOVERY=false
echo.
echo  Making the JustGamingChat Windows app on this computer. This takes 5 to 10 minutes the first time.
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo  Node.js is not installed. Install the LTS version from https://nodejs.org , then double-click this file again.
  echo.
  pause
  exit /b 1
)
copy /Y server.js app\ >nul
copy /Y multichat.html app\ >nul
copy /Y og.png app\ >nul
copy /Y favicon.svg app\ >nul
copy /Y README.txt app\ >nul
cd app
call npm install --no-audit --no-fund
call npx electron-builder --win
echo.
if exist dist\*.exe (
  echo  DONE. Open the "app\dist" folder: run  JustGamingChat Setup 1.0.0.exe  to install it, or use the portable .exe without installing.
  start "" "dist"
) else (
  echo  It did not work. Copy the red text above and send it to me.
)
echo.
pause

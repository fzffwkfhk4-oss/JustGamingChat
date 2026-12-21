@echo off
title Multi Chat
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org ^(the LTS button^), install it, then run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo First start: installing the TikTok add-on ^(needs internet, takes a minute^)...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 echo Could not install the TikTok add-on. Twitch, Kick and YouTube still work.
)
echo Starting Multi Chat... leave this window open while you stream.
start "" http://localhost:3000/
node server.js
pause

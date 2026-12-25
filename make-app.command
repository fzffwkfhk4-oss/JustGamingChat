#!/bin/bash
cd "$(dirname "$0")"
echo
echo " Making the JustGamingChat Mac app on this computer. This takes 5 to 10 minutes the first time."
echo
if ! command -v node >/dev/null 2>&1; then
  echo " Node.js is not installed. Install the LTS version from https://nodejs.org , then double-click this file again."
  read -n 1 -s -r -p "Press any key to close"; exit 1
fi
cp -f server.js multichat.html og.png favicon.svg README.txt app/
cd app
npm install --no-audit --no-fund
npx electron-builder --mac
echo
if ls dist/*.dmg >/dev/null 2>&1; then echo " DONE. Open the app/dist folder and open the .dmg to install (right-click -> Open the first time)."; open dist; else echo " It did not work. Copy the text above and send it to me."; fi
read -n 1 -s -r -p "Press any key to close"

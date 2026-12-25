#!/bin/bash
cd "$(dirname "$0")"
echo
echo " Making the JustGamingChat Mac app on this computer (no GitHub needed). This takes a few minutes."
echo
if ! command -v node >/dev/null 2>&1; then
  echo " Node.js is not installed. Install the LTS version from https://nodejs.org , then double-click this file again."
  read -n 1 -s -r -p "Press any key to close"; exit 1
fi
if [ "$(uname -m)" = "arm64" ]; then T=node20-macos-arm64; else T=node20-macos-x64; fi
npm install --omit=dev --no-audit --no-fund
npx --yes @yao-pkg/pkg@latest server.js --targets $T --output JustGamingChat-Mac
chmod +x JustGamingChat-Mac 2>/dev/null
echo
if [ -f JustGamingChat-Mac ]; then echo " DONE. Double-click JustGamingChat-Mac in this folder (right-click -> Open the first time)."; else echo " It did not work. Copy the text above and send it to me."; fi
read -n 1 -s -r -p "Press any key to close"

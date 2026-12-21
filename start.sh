#!/bin/sh
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Install Node.js 18+ from https://nodejs.org first"; exit 1; }
[ -d node_modules ] || npm install --omit=dev --no-audit --no-fund || echo "TikTok add-on not installed; the rest still works"
node server.js

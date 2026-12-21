#!/bin/bash
# Multi Chat for Mac: double-click this file.
cd "$(dirname "$0")" || exit 1
xattr -dr com.apple.quarantine . 2>/dev/null          # lets macOS run the files from a downloaded zip

# Finder launches without your shell setup, so look in the usual places for Node.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.nvm/current/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  NVM_NODE=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -1)
  [ -n "$NVM_NODE" ] && export PATH="$NVM_NODE:$PATH"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found."
  echo "Install the LTS version from https://nodejs.org (or run: brew install node), then double-click this again."
  open "https://nodejs.org/en/download" 2>/dev/null
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi

[ -d node_modules ] || npm install --omit=dev --no-audit --no-fund || echo "TikTok add-on not installed; the rest still works"

(sleep 2; open "http://localhost:3000/") &
echo "Multi Chat is starting. Close this window (or press Ctrl+C) to stop everything."
exec node server.js

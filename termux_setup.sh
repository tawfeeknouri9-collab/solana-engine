#!/usr/bin/env bash
set -euo pipefail

echo "=============================================="
echo " Solana Intelligence Engine — Termux Setup"
echo " Read-only paper mode (no keys, no signing)"
echo "=============================================="

# 1. Check basic Termux environment
if ! command -v pkg >/dev/null 2>&1; then
  echo "Note: 'pkg' not found. Continuing with system Node/npm."
else
  echo "[1/5] Updating Termux package index and checking Node.js..."
  pkg update -y
  if ! command -v node >/dev/null 2>&1; then
    pkg install -y nodejs git
  fi
fi

# 2. Verify Node.js >= 22 (required for built-in node:sqlite)
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node is not installed. Run: pkg install nodejs"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "ERROR: Node.js $(node -v) detected. This app requires Node.js 22+ for built-in node:sqlite."
  echo "Fix in Termux: pkg update && pkg upgrade -y && pkg install -y nodejs"
  exit 1
fi

node -e "import('node:sqlite').then(() => console.log('node:sqlite OK on Node ' + process.version)).catch((e) => { console.error(e); process.exit(1); })"

# 3. Lightweight dependency install (skip audit/fund chatter & esbuild peerOptional mismatch on npm 12+)
echo "[2/5] Installing npm packages (lightweight mode)..."
npm install --legacy-peer-deps --no-audit --no-fund

# 4. Build static production bundle (uses much less RAM & battery than Vite dev mode)
echo "[3/5] Building production UI bundle..."
npm run build

# 5. Verify core math, SQLite WAL, policies, and Phase 1/2/3 fixture gates
echo "[4/5] Running unit and fixture verification..."
npm run test:fixtures

# 6. Acquire Termux wake-lock if available so Android does not sleep the process
if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
  echo "Wake lock enabled (run 'termux-wake-unlock' after stopping the server)."
else
  echo "Tip: Install Termux:API or run 'termux-wake-lock' if Android sleeps the server."
fi

echo "[5/5] Starting local read-only server on http://localhost:3000"
echo "Press Ctrl+C to stop cleanly."
NODE_ENV=production npm start

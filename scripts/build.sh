#!/bin/bash
# Ruflo Web UI — One-click Build
# Compiles the Ruflo CLI monorepo + installs frontend/backend dependencies
set -e

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo ""
echo "  Ruflo Build"
echo "  ─────────────────────"
echo ""

# ─── Check pnpm ──────────────────────────────────────────
if ! command -v pnpm &>/dev/null; then
  echo "  [1/4] Installing pnpm..."
  npm install -g pnpm
else
  echo "  [1/4] pnpm ready ($(pnpm -v))"
fi

# ─── Compile Ruflo CLI monorepo ───────────────────────────
echo "  [2/4] Compiling Ruflo CLI (v3 monorepo)..."
cd "$ROOT_DIR/v3"
pnpm install --frozen-lockfile 2>/dev/null || pnpm install
pnpm -r build

echo "        CLI compiled: $ROOT_DIR/v3/@claude-flow/cli/bin/cli.js"

# ─── Install backend dependencies ────────────────────────
echo "  [3/4] Installing backend dependencies..."
cd "$ROOT_DIR/scripts"
npm install --silent 2>/dev/null || npm install

# ─── Install frontend dependencies ───────────────────────
echo "  [4/4] Installing frontend dependencies..."
cd "$ROOT_DIR/frontend"
npm install --silent 2>/dev/null || npm install

echo ""
echo "  ───────────────────────────────────────────"
echo "  Build complete!"
echo ""
echo "  Next: bash scripts/start.sh"
echo "  ───────────────────────────────────────────"
echo ""

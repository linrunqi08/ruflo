#!/bin/bash
# Ruflo Web UI — One-click Startup
# Usage: bash scripts/start.sh
set -e

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPTS_DIR="$ROOT_DIR/scripts"
FRONTEND_DIR="$ROOT_DIR/frontend"
BACKEND_PORT=3002
FRONTEND_PORT=3001

echo ""
echo "  Ruflo Web UI Startup"
echo "  ─────────────────────"
echo "  Root:     $ROOT_DIR"
echo ""

# ─── Pre-checks ───────────────────────────────────────────
check_cmd() {
  if ! command -v "$1" &>/dev/null; then
    echo "  [ERROR] $1 not found. Please install it first."
    exit 1
  fi
}

check_cmd node
check_cmd npm
check_cmd claude

NODE_VER=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VER" -lt 18 ]; then
  echo "  [ERROR] Node.js >= 18 required (found v$(node -v))"
  exit 1
fi

# ─── Kill existing processes ──────────────────────────────
echo "  [1/5] Cleaning up ports $BACKEND_PORT, $FRONTEND_PORT..."
lsof -ti:$BACKEND_PORT 2>/dev/null | xargs kill -9 2>/dev/null || true
lsof -ti:$FRONTEND_PORT 2>/dev/null | xargs kill -9 2>/dev/null || true
sleep 1

# ─── Install dependencies ────────────────────────────────
echo "  [2/5] Installing backend dependencies..."
cd "$SCRIPTS_DIR"
if [ ! -d "node_modules" ]; then
  npm install --silent 2>/dev/null
fi

echo "  [3/5] Installing frontend dependencies..."
cd "$FRONTEND_DIR"
if [ ! -d "node_modules" ]; then
  npm install --silent 2>/dev/null
fi

# ─── Compile Ruflo CLI (if needed) ────────────────────────
CLI_BIN="$ROOT_DIR/v3/@claude-flow/cli/bin/cli.js"
if [ ! -f "$CLI_BIN" ]; then
  echo "  [3.5/5] Compiling Ruflo CLI (first time only)..."
  cd "$ROOT_DIR/v3"
  if command -v pnpm &>/dev/null; then
    pnpm install && pnpm -r build
  else
    npm install -g pnpm && pnpm install && pnpm -r build
  fi
fi

# ─── Start backend ────────────────────────────────────────
echo "  [4/5] Starting backend (port $BACKEND_PORT)..."
cd "$SCRIPTS_DIR"
npx tsx start-server.ts > /tmp/ruflo-backend.log 2>&1 &
BACKEND_PID=$!

# Wait for backend to be ready
for i in {1..10}; do
  if curl -s http://localhost:$BACKEND_PORT/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! curl -s http://localhost:$BACKEND_PORT/health >/dev/null 2>&1; then
  echo "  [ERROR] Backend failed to start. Check /tmp/ruflo-backend.log"
  cat /tmp/ruflo-backend.log | tail -10
  exit 1
fi

# ─── Start frontend ──────────────────────────────────────
echo "  [5/5] Starting frontend (port $FRONTEND_PORT)..."
cd "$FRONTEND_DIR"
npx next dev -p $FRONTEND_PORT > /tmp/ruflo-frontend.log 2>&1 &
FRONTEND_PID=$!

# Wait for frontend
for i in {1..15}; do
  if curl -s http://localhost:$FRONTEND_PORT >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo ""
echo "  ───────────────────────────────────────────"
echo "  Ruflo Web UI is running!"
echo ""
echo "  Frontend:  http://localhost:$FRONTEND_PORT"
echo "  Backend:   http://localhost:$BACKEND_PORT"
echo "  Health:    http://localhost:$BACKEND_PORT/health"
echo ""
echo "  Logs:"
echo "    Backend:  /tmp/ruflo-backend.log"
echo "    Frontend: /tmp/ruflo-frontend.log"
echo ""
echo "  PIDs:"
echo "    Backend:  $BACKEND_PID"
echo "    Frontend: $FRONTEND_PID"
echo ""
echo "  To stop: kill $BACKEND_PID $FRONTEND_PID"
echo "  Or:      bash scripts/stop.sh"
echo "  ───────────────────────────────────────────"
echo ""

# Keep script running so ctrl-c kills both
trap "kill $BACKEND_PID $FRONTEND_PID 2>/dev/null; echo '  Stopped.'; exit 0" INT TERM
wait

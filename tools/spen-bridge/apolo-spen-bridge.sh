#!/data/data/com.termux/files/usr/bin/sh
# Apolo Canvas — Idempotent headless Termux:Boot launcher for spen-bridge

PID_FILE="$HOME/.spen-bridge.pid"
LOG_FILE="$HOME/.spen-bridge.log"
BRIDGE_SCRIPT="$HOME/spen-bridge/spen-bridge.mjs"
NODE_BIN="/data/data/com.termux/files/usr/bin/node"

if [ -f "$PID_FILE" ]; then
    OLD_PID=$(cat "$PID_FILE" 2>/dev/null)
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
        exit 0
    fi
fi

if command -v termux-wake-lock >/dev/null 2>&1; then
    termux-wake-lock >/dev/null 2>&1 || true
fi

if [ ! -x "$NODE_BIN" ]; then
    NODE_BIN=$(command -v node 2>/dev/null || echo "node")
fi

nohup "$NODE_BIN" "$BRIDGE_SCRIPT" > "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"

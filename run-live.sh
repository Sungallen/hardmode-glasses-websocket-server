#!/usr/bin/env bash
#
# Run with live Mentra glasses:
#   1. server.ts connects to glasses, writes frames to a0975671396@gmail.com/latest.jpg
#   2. test-bridge.ts on port 7001 reads from disk, serves dashboard + bridge
#   3. Python agents + core_loop.py poll from bridge
#
# Dashboard at http://localhost:7001
# Ctrl-C to stop everything.

set -e
cd "$(dirname "$0")"

BRIDGE_URL="http://localhost:7001"
CLAUDE_FLAG=""

for arg in "$@"; do
    case "$arg" in
        --no-claude) CLAUDE_FLAG="--no-claude" ;;
    esac
done

cleanup() {
    echo ""
    echo "Stopping all processes..."
    kill $(jobs -p) 2>/dev/null
    wait 2>/dev/null
    echo "All stopped."
}
trap cleanup EXIT INT TERM

echo "=== Hardmode Glasses — Live Mode ==="
echo "  Glasses server: port 3000 (WebSocket + disk writes)"
echo "  Bridge:         $BRIDGE_URL (reads from disk + dashboard)"
echo "  Claude:         ${CLAUDE_FLAG:-enabled for agents}"
echo ""

# 1. Glasses server (writes frames to disk, bridge disabled)
echo "Starting glasses server..."
BRIDGE_ENABLED=false bun run server.ts &
sleep 2

# 2. Bridge (reads from disk, serves dashboard)
echo "Starting bridge server..."
bun run test-bridge.ts &
sleep 1

if ! curl -s "$BRIDGE_URL/status" > /dev/null 2>&1; then
    echo "ERROR: Bridge failed to start on $BRIDGE_URL"
    exit 1
fi
echo "Bridge ready at $BRIDGE_URL"
echo ""

# 3. Python agents
echo "Starting Python agents..."
source venv/bin/activate

python agents/rover_agent.py     $CLAUDE_FLAG --http-port 8001 &
python agents/butterfly_agent.py $CLAUDE_FLAG --http-port 8002 &
python agents/body_agent.py      $CLAUDE_FLAG --http-port 8003 &
python agents/log_agent.py                    --http-port 8004 &

sleep 2
echo "Agents running on ports 8001-8004"
echo ""

# 4. Core loop — polls bridge for frames
echo "=== Starting core loop ==="
echo "  Open http://localhost:7001 to see the dashboard"
echo ""

python core_loop.py \
    --bridge "$BRIDGE_URL" \
    --http-agents "$BRIDGE_URL" http://localhost:8001 http://localhost:8002 http://localhost:8003 http://localhost:8004

#!/usr/bin/env bash
#
# Run the full demo stack:
#   1. Test bridge on port 7001 (serves sunflower images + dashboard)
#   2. Python agents (ports 8001-8004)
#   3. core_loop.py polling from bridge + demo script
#
# The dashboard at http://localhost:7001 shows live camera feed,
# Claude Vision analysis, and agent activity.
#
# Usage:
#   ./run-demo.sh                           # Demo script mode
#   ./run-demo.sh --no-claude               # Skip Claude for agent behavior
#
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

echo "=== Hardmode Glasses — Full Demo Stack ==="
echo "  Bridge:      $BRIDGE_URL (dashboard + frame source)"
echo "  Claude:      ${CLAUDE_FLAG:-enabled for agents}"
echo "  Demo script: demos/example_demo.json"
echo ""

# 1. Start the test bridge (serves images + dashboard)
echo "Starting bridge server..."
bun run test-bridge.ts &
sleep 1

if ! curl -s "$BRIDGE_URL/status" > /dev/null 2>&1; then
    echo "ERROR: Bridge failed to start on $BRIDGE_URL"
    exit 1
fi
echo "Bridge ready at $BRIDGE_URL"
echo ""

# 2. Start Python agents
echo "Starting Python agents..."
source venv/bin/activate

python agents/rover_agent.py     $CLAUDE_FLAG --http-port 8001 &
python agents/butterfly_agent.py $CLAUDE_FLAG --http-port 8002 &
python agents/body_agent.py      $CLAUDE_FLAG --http-port 8003 &
python agents/log_agent.py                    --http-port 8004 &

sleep 2
echo "Agents running on ports 8001-8004"
echo ""

# 3. Start core loop — bridge is BOTH frame source AND an HTTP agent target
echo "=== Starting core loop with demo script ==="
echo "  Open http://localhost:7001 to see the dashboard"
echo ""

python core_loop.py \
    --bridge "$BRIDGE_URL" \
    --demo-script demos/example_demo.json \
    --http-agents "$BRIDGE_URL" http://localhost:8001 http://localhost:8002 http://localhost:8003 http://localhost:8004

#!/bin/sh
# Install Visual Bench as an always-on macOS LaunchAgent (modeled on personal-app/app/deploy/install.sh).
#
#   sh deploy/install.sh          # build UI, install & load LaunchAgent, optionally expose on Tailscale
#   sh deploy/install.sh status   # check LaunchAgent + HTTP health + Tailscale Serve
#   sh deploy/install.sh remove   # unload LaunchAgent and stop Tailscale Serve
set -eu
cd "$(dirname "$0")/.."
REPO_DIR="$(pwd)"
AGENTS="$HOME/Library/LaunchAgents"
DOMAIN="gui/$(id -u)"
LABEL="ai.bench.server"
PORT="${BENCH_PORT:-4321}"
TAILNET_PORT="${BENCH_TAILNET_PORT:-8447}"
TAILSCALE="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
NODE_BIN="$(command -v node)"

case "${1:-install}" in
  status)
    launchctl list | grep "$LABEL" || echo "no $LABEL agent loaded"
    curl -s -o /dev/null -w "server: HTTP %{http_code}\n" "http://127.0.0.1:$PORT/api/health" || true
    if [ -x "$TAILSCALE" ]; then
      "$TAILSCALE" serve status | grep -A1 ":$TAILNET_PORT" || echo "not on tailnet"
    fi
    exit 0 ;;
  remove)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$AGENTS/$LABEL.plist"
    if [ -x "$TAILSCALE" ]; then
      "$TAILSCALE" serve --https="$TAILNET_PORT" off 2>/dev/null || true
    fi
    echo "removed $LABEL"
    exit 0 ;;
esac

npm run build
mkdir -p "$HOME/Library/Logs/visual-bench" "$AGENTS"
sed \
  -e "s|__NODE_BIN__|$NODE_BIN|g" \
  -e "s|__REPO_DIR__|$REPO_DIR|g" \
  -e "s|__HOME__|$HOME|g" \
  -e "s|__PATH__|$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin|g" \
  deploy/ai.bench.server.plist > "$AGENTS/$LABEL.plist"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
sleep 1
launchctl bootstrap "$DOMAIN" "$AGENTS/$LABEL.plist"
echo "loaded $LABEL on http://127.0.0.1:$PORT"

if [ -x "$TAILSCALE" ] && [ "${BENCH_ENABLE_TAILSCALE:-1}" = "1" ]; then
  "$TAILSCALE" serve --bg --https="$TAILNET_PORT" "http://127.0.0.1:$PORT" >/dev/null 2>&1 || true
  echo "tailnet serve active on port $TAILNET_PORT"
fi
sh deploy/install.sh status

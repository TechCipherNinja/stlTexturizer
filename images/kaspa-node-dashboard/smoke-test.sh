#!/bin/bash
# Starts the real Umbrel compose file on mainnet and checks the node version, that the dashboard
# gets its data and log, and that apps made for the official Rusty Kaspad app find this node.
# Usage: smoke-test.sh <dashboard image already loaded in docker>
set -euo pipefail

IMAGE="$1"
APP=maker-rusty-kaspad
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export APP_DATA_DIR="$(mktemp -d)"
chmod 755 "$APP_DATA_DIR"
mkdir -p "$APP_DATA_DIR/data/app"

# Umbrel provides app_proxy
cat > "$APP_DATA_DIR/override.yml" <<YML
services:
  app_proxy:
    image: $IMAGE
  dashboard:
    image: $IMAGE
    ports: ["4321:4321"]
YML

# --compatibility gives containers the same underscore names as on Umbrel
compose() {
  docker compose --compatibility -p "$APP" -f "$ROOT/$APP/docker-compose.yml" -f "$APP_DATA_DIR/override.yml" "$@"
}
trap 'compose logs --no-color --tail 40; compose down -v' EXIT

compose up -d kaspad dashboard
EXPECTED="$(sed -n 's/^version: "\(.*\)"/\1/p' "$ROOT/$APP/umbrel-app.yml")"

for _ in $(seq 45); do
  STATUS="$(curl -fsS http://localhost:4321/api/info/dashboard 2>/dev/null || true)"
  # The uptime comes from the log file, so this also proves that the dashboard can read it
  if python3 - "$EXPECTED" "$STATUS" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[2])
    ok = data["kaspad"]["version"] == sys.argv[1] and data["kaspad"]["uptime"]["uptime_formatted"] \
        and data["kaspad"]["network"] == "kaspa-mainnet" and data["kaspad"]["isUtxoIndexed"]
except (ValueError, KeyError):
    ok = False
sys.exit(0 if ok else 1)
PY
  then
    docker exec "${APP}_dashboard_1" python -c "import socket; socket.create_connection(('rusty-kaspad_kaspad_1', 16110), 5)"
    curl -fsS http://localhost:4321/ | grep -q themeSelect
    curl -fsS http://localhost:4321/tailwind.css | grep -q zinc-900
    sleep 30
    echo "after 30 more seconds: $(curl -fsS http://localhost:4321/api/info/dashboard | head -c 700)"
    SECONDS=0
    compose stop kaspad
    echo "node stopped in ${SECONDS}s"
    test "$SECONDS" -lt 60
    echo "smoke test passed"
    exit 0
  fi
  sleep 2
done
echo "smoke test failed, last status: $STATUS"
exit 1

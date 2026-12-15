#!/bin/bash
# Starts the real Umbrel compose file with a Rusty Kaspad simnet node and checks that the
# services reach each other. Usage: smoke-test.sh <image already loaded in docker>
set -euo pipefail

IMAGE="$1"
APP=maker-kaspa-graph-inspector
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
export APP_DATA_DIR="$WORK"
mkdir -p "$WORK/data/db"
sudo chown -R 1000:1000 "$WORK/data"

# Umbrel provides app_proxy and runs the node as a separate app on the same network
cat > "$WORK/override.yml" <<YML
services:
  app_proxy:
    image: $IMAGE
    command: web
    restart: "no"
  web:
    image: $IMAGE
    ports: ["8080:8080"]
  processing:
    image: $IMAGE
    environment:
      KGI_NETWORK_ARGS: --simnet
  kaspad:
    image: kaspanet/rusty-kaspad:v2.1.0
    container_name: rusty-kaspad_kaspad_1
    command: kaspad --simnet --nodnsseed --disable-upnp --yes --nologfiles --rpclisten=0.0.0.0:16110
YML

# --compatibility gives containers the same underscore names as on Umbrel
compose() {
  docker compose --compatibility -p "$APP" -f "$ROOT/$APP/docker-compose.yml" -f "$WORK/override.yml" "$@"
}
trap 'compose logs --no-color --tail 40; compose down -v' EXIT

compose up -d kaspad db processing web

# A simnet node without miners never reports being synced, so "node-syncing" is as far as it gets:
# it proves that the migrations ran and that the node answered.
for _ in $(seq 60); do
  STATUS="$(curl -fsS http://localhost:8080/api/syncStatus 2>/dev/null || true)"
  echo "status: $STATUS"
  case "$STATUS" in
    *node-syncing*|*live*)
      curl -fsS http://localhost:8080/api/appConfig | tee /dev/stderr | grep -q kaspa-simnet
      curl -fsS http://localhost:8080/ | grep -q kgi-root
      echo "smoke test passed"
      exit 0
      ;;
  esac
  sleep 2
done
echo "smoke test failed"
exit 1

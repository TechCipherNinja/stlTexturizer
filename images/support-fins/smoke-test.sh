#!/bin/bash
# Starts the real Umbrel compose file and checks the page is served without the removed
# parts. Usage: smoke-test.sh <image already loaded in docker>
set -euo pipefail

IMAGE="$1"
APP=maker-support-fins
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"

# Umbrel provides app_proxy; here it is replaced by a published port
cat > "$WORK/override.yml" <<YML
services:
  app_proxy:
    image: $IMAGE
    restart: "no"
  web:
    image: $IMAGE
    ports: ["8080:8080"]
YML

compose() {
  docker compose --compatibility -p "$APP" -f "$ROOT/$APP/docker-compose.yml" -f "$WORK/override.yml" "$@"
}
trap 'compose logs --no-color --tail 40; compose down -v' EXIT

compose up -d web

for _ in $(seq 30); do
  if PAGE="$(curl -fsS http://localhost:8080/ 2>/dev/null)"; then
    grep -q 'id="drop"' <<<"$PAGE"                   || { echo "not the Support Fins page"; exit 1; }
    ! grep -qi 'ko-fi' <<<"$PAGE"                  || { echo "Ko-fi still on the page"; exit 1; }
    ! grep -q 'id="plugins"' <<<"$PAGE"               || { echo "plugins menu still on the page"; exit 1; }
    ! grep -q 'class="btn gh' <<<"$PAGE"              || { echo "GitHub button still on the page"; exit 1; }
    ! grep -q 'ui/plugins.js' <<<"$(curl -fsS http://localhost:8080/app.js)" || { echo "app.js still loads plugins"; exit 1; }
    curl -fsS -o /dev/null http://localhost:8080/vendor/three/three.module.js \
      || curl -fsS -o /dev/null http://localhost:8080/vendor/three/three.core.js
    echo "smoke test passed"
    exit 0
  fi
  sleep 1
done
echo "smoke test failed"
exit 1

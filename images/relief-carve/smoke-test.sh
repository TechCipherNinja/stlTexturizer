#!/bin/bash
# Starts the real Umbrel compose file and checks the page, the AI depth model and the
# bit library. Usage: smoke-test.sh <image already loaded in docker>
set -euo pipefail

IMAGE="$1"
APP=maker-relief-carve
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
mkdir -p "$WORK/data" && chmod 777 "$WORK/data"

# Umbrel provides app_proxy and APP_DATA_DIR; here they are replaced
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
  APP_DATA_DIR="$WORK" docker compose --compatibility -p "$APP" \
    -f "$ROOT/$APP/docker-compose.yml" -f "$WORK/override.yml" "$@"
}
trap 'compose logs --no-color --tail 40; compose down -v' EXIT

compose up -d web

for _ in $(seq 40); do
  if PAGE="$(curl -fsS http://localhost:8080/ 2>/dev/null)"; then
    grep -q 'Relief Carve' <<<"$PAGE"                          || { echo "not the Relief Carve page"; exit 1; }
    curl -fsS -o /dev/null http://localhost:8080/vendor/three.module.js
    curl -fsS -o /dev/null http://localhost:8080/vendor/OrbitControls.js
    curl -fsS -o /dev/null http://localhost:8080/vendor/fflate.mjs
    curl -fsS -o /dev/null http://localhost:8080/js/worker.js
    HEALTH="$(curl -fsS http://localhost:8080/api/health)"
    echo "health: $HEALTH"
    grep -q '"depth": true' <<<"$HEALTH"                        || { echo "depth model missing"; exit 1; }

    # real inference on a generated test image (a bright disc on black)
    docker run --rm --entrypoint python3 "$IMAGE" -c "
from PIL import Image, ImageDraw; import io, sys
im = Image.new('RGB', (320, 240)); ImageDraw.Draw(im).ellipse((80, 40, 240, 200), fill=(230, 230, 230))
b = io.BytesIO(); im.save(b, 'PNG'); sys.stdout.buffer.write(b.getvalue())" > "$WORK/t.png"
    HDRS="$(curl -fsS -D - -o "$WORK/d.bin" -X POST --data-binary @"$WORK/t.png" 'http://localhost:8080/api/depth?size=266')"
    W="$(grep -i '^x-width' <<<"$HDRS" | tr -dc 0-9)"; H="$(grep -i '^x-height' <<<"$HDRS" | tr -dc 0-9)"
    SIZE="$(stat -c %s "$WORK/d.bin")"
    echo "depth: ${W}x${H}, $SIZE bytes, $(grep -i '^x-seconds' <<<"$HDRS")"
    [ "$SIZE" -eq $((W * H * 4)) ] && [ "$W" -gt 0 ]           || { echo "bad depth output"; exit 1; }

    # bit library persists to the data volume (as uid 1000)
    curl -fsS -X PUT -H 'Content-Type: application/json' \
      --data '[{"id":"custom-x","custom":true,"name":"Test bit","type":"ball","diameter":1}]' \
      http://localhost:8080/api/tools >/dev/null
    grep -q 'Test bit' <(curl -fsS http://localhost:8080/api/tools) || { echo "tools not saved"; exit 1; }
    echo "smoke test passed"
    exit 0
  fi
  sleep 1
done
echo "smoke test failed"
exit 1

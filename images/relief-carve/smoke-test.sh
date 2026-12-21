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

    for m in da3 da2; do
      grep -q "\"$m\": {\"available\": true" <<<"$HEALTH"          || { echo "model $m missing"; exit 1; }
    done

    # real inference on a generated test image (a bright disc on black)
    docker run --rm --entrypoint python3 "$IMAGE" -c "
from PIL import Image, ImageDraw; import io, sys
im = Image.new('RGB', (640, 480)); d = ImageDraw.Draw(im); d.ellipse((160, 80, 480, 400), fill=(230, 230, 230))
d.rectangle((280, 200, 360, 280), fill=(90, 90, 90))
b = io.BytesIO(); im.save(b, 'PNG'); sys.stdout.buffer.write(b.getvalue())" > "$WORK/t.png"
    for run in "da2 standard" "da3 standard" "da3 high" "da3 max"; do
      set -- $run
      HDRS="$(curl -sS --max-time 900 -D - -o "$WORK/d.bin" -X POST --data-binary @"$WORK/t.png" "http://localhost:8080/api/depth?model=$1&quality=$2&wait=1")"
      if ! grep -q "^HTTP/1.[01] 200" <<<"$HDRS"; then echo "depth $1/$2 failed: $(head -c 600 "$WORK/d.bin")"; exit 1; fi
      W="$(grep -i '^x-width' <<<"$HDRS" | tr -dc 0-9)"; H="$(grep -i '^x-height' <<<"$HDRS" | tr -dc 0-9)"
      SIZE="$(stat -c %s "$WORK/d.bin")"
      echo "depth $1/$2: ${W}x${H}, $(grep -i '^x-seconds' <<<"$HDRS" | tr -d '\r') ($(nproc) CPUs)"
      [ "$SIZE" -eq $((W * H * 4)) ] && [ "$W" -gt 0 ]           || { echo "bad depth output"; exit 1; }
      python3 - "$WORK/d.bin" "$W" "$H" <<'PY'
import sys, struct, math
w, h = int(sys.argv[2]), int(sys.argv[3])
data = open(sys.argv[1], 'rb').read()
v = struct.unpack('<%df' % (w * h), data)
c = v[(h // 2) * w + w // 2]; corner = v[5 * w + 5]
assert all(math.isfinite(x) for x in v[:: max(1, len(v) // 5000)]), 'non-finite depth'
print('  centre %.2f, corner %.2f' % (c, corner))
print('  (disc nearer than background: %s)' % (c > corner))
PY
    done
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

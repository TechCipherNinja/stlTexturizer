#!/bin/sh
# Starts the rusty-kaspa Stratum bridge against an existing kaspad node
# (on umbrelOS: the Rusty Kaspad app, container rusty-kaspad_kaspad_1).
set -eu

CONFIG="${CONFIG_PATH:-/data/config.yaml}"
KASPAD_HOST="${KASPAD_HOST:-rusty-kaspad_kaspad_1}"
KASPAD_GRPC_PORT="${KASPAD_GRPC_PORT:-16110}"

# First run: seed an editable config into the persistent data folder.
if [ ! -f "$CONFIG" ]; then
  echo "[entrypoint] No config at $CONFIG, writing defaults"
  cp /app/config.default.yaml "$CONFIG"
fi

# Resolve the node's container name to an IP (the gRPC client is given
# an IP:port), waiting until the Rusty Kaspad container is up.
while :; do
  KASPAD_IP="$(getent hosts "$KASPAD_HOST" | awk '{print $1; exit}' || true)"
  [ -n "$KASPAD_IP" ] && break
  echo "[entrypoint] Waiting for Kaspa node '$KASPAD_HOST' to come online..."
  sleep 5
done

KASPAD_ADDRESS="${KASPAD_IP}:${KASPAD_GRPC_PORT}"
echo "[entrypoint] Using Kaspa node gRPC at $KASPAD_ADDRESS ($KASPAD_HOST)"

# Keep kaspad_address pointed at the node, since the container IP can
# change between restarts. Everything else in the config stays as edited.
if grep -q '^kaspad_address:' "$CONFIG"; then
  sed -i "s|^kaspad_address:.*|kaspad_address: \"${KASPAD_ADDRESS}\"|" "$CONFIG"
else
  printf 'kaspad_address: "%s"\n%s\n' "$KASPAD_ADDRESS" "$(cat "$CONFIG")" > "$CONFIG.tmp"
  mv "$CONFIG.tmp" "$CONFIG"
fi

# The bridge waits on its own until the node is synced.
exec /usr/local/bin/stratum-bridge --config "$CONFIG" --node-mode external "$@"

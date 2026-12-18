#!/bin/sh
# Starts the ZKas + Kaspa dual mining bridge against the ZKas node in this app
# and the Rusty Kaspad app's Kaspa node.
set -eu

CONFIG="${CONFIG_PATH:-/data/config.yaml}"
ZKAS_HOST="${ZKAS_HOST:-zkas-node}"
ZKAS_GRPC_PORT="${ZKAS_GRPC_PORT:-16810}"
# First name that resolves wins: the Maker store node, then the official app's name
KASPA_HOSTS="${KASPA_HOSTS:-maker-rusty-kaspad_kaspad_1 rusty-kaspad_kaspad_1}"
KASPA_GRPC_PORT="${KASPA_GRPC_PORT:-16110}"

if [ ! -f "$CONFIG" ]; then
  echo "[entrypoint] No config at $CONFIG, writing defaults"
  cp /app/config.default.yaml "$CONFIG"
fi

resolve() { getent hosts "$1" | awk '{print $1; exit}' || true; }

set_key() {
  # set_key KEY VALUE: replace a top-level key, or add it before "instances:"
  if grep -q "^$1:" "$CONFIG"; then
    sed -i "s|^$1:.*|$1: \"$2\"|" "$CONFIG"
  else
    awk -v line="$1: \"$2\"" 'BEGIN{done=0} /^instances:/ && !done {print line; done=1} {print} END{if(!done) print line}' "$CONFIG" > "$CONFIG.tmp"
    mv "$CONFIG.tmp" "$CONFIG"
  fi
}

# ZKas node (same app): wait until its container is up
while :; do
  ZKAS_IP="$(resolve "$ZKAS_HOST")"
  [ -n "$ZKAS_IP" ] && break
  echo "[entrypoint] Waiting for the ZKas node '$ZKAS_HOST'..."
  sleep 5
done
set_key kaspad_address "${ZKAS_IP}:${ZKAS_GRPC_PORT}"
echo "[entrypoint] ZKas node gRPC at ${ZKAS_IP}:${ZKAS_GRPC_PORT}"

# Kaspa node (Rusty Kaspad app): needed for the KAS side of merged mining
KASPA_IP=""
i=0
while [ -z "$KASPA_IP" ] && [ "$i" -lt 24 ]; do
  for h in $KASPA_HOSTS; do
    KASPA_IP="$(resolve "$h")"
    if [ -n "$KASPA_IP" ]; then KASPA_NAME="$h"; break; fi
  done
  [ -n "$KASPA_IP" ] && break
  echo "[entrypoint] Waiting for the Kaspa node ($KASPA_HOSTS)..."
  i=$((i + 1))
  sleep 5
done
if [ -n "$KASPA_IP" ]; then
  set_key merged_kaspa_address "${KASPA_IP}:${KASPA_GRPC_PORT}"
  echo "[entrypoint] Kaspa node gRPC at ${KASPA_IP}:${KASPA_GRPC_PORT} (${KASPA_NAME})"
else
  echo "[entrypoint] Kaspa node not found; mining ZKAS only until the next restart"
fi

exec /usr/local/bin/stratum-bridge --config "$CONFIG" --node-mode external "$@"

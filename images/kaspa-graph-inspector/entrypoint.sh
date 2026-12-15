#!/bin/sh
# One image, two services:
#   processing  follows the kaspa node and writes the DAG to postgres
#   web         serves the web UI and its API
set -eu

case "${1:-}" in
  processing)
    KASPAD_HOST="${KASPAD_HOST:-rusty-kaspad_kaspad_1}"
    KASPAD_GRPC_PORT="${KASPAD_GRPC_PORT:-16110}"
    cd /app/processing
    # KGI_NETWORK_ARGS is empty on mainnet, or e.g. "--testnet --netsuffix=10"
    # shellcheck disable=SC2086
    exec ./processing \
      --connection-string="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT:-5432}/${POSTGRES_DB}?sslmode=disable" \
      --rpcserver="${KASPAD_HOST}:${KASPAD_GRPC_PORT}" \
      --history-hours="${HISTORY_HOURS:-1}" \
      --logdir=/tmp/kgi-logs \
      ${KGI_NETWORK_ARGS:-}
    ;;
  web)
    cd /app/api
    exec node dist/api.js
    ;;
  *)
    echo "usage: processing | web" >&2
    exit 64
    ;;
esac

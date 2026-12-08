# Kaspa Stratum Bridge (official rusty-kaspa bridge) for umbrelOS
# Builds the `stratum-bridge` binary from kaspanet/rusty-kaspa at a pinned tag,
# plus the patches in ./patches (dashboard hashrate chart and wallet balance).
# Keep RUSTY_KASPA_REF in step with the Rusty Kaspad version on Umbrel.

ARG RUSTY_KASPA_REF=v2.1.0

FROM rust:1-bookworm AS builder
ARG RUSTY_KASPA_REF

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      protobuf-compiler libprotobuf-dev clang libclang-dev \
      pkg-config libssl-dev git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git clone --depth 1 --branch "${RUSTY_KASPA_REF}" \
      https://github.com/kaspanet/rusty-kaspa.git .

# Local dashboard additions (hashrate chart, wallet balance lookup)
COPY patches/ /patches/
RUN for p in /patches/*.patch; do echo "Applying $p"; git apply "$p"; done

RUN cargo build --release -p kaspa-stratum-bridge --bin stratum-bridge \
 && strip target/release/stratum-bridge

# ---------------------------------------------------------------------------
FROM debian:bookworm-slim
ARG RUSTY_KASPA_REF

LABEL org.opencontainers.image.title="kaspa-stratum-bridge" \
      org.opencontainers.image.description="Official rusty-kaspa Stratum bridge, packaged for umbrelOS" \
      org.opencontainers.image.source="https://github.com/kaspanet/rusty-kaspa" \
      org.opencontainers.image.version="${RUSTY_KASPA_REF}"

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3 tini \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /app /data \
 && chown 1000:1000 /data

COPY --from=builder /src/target/release/stratum-bridge /usr/local/bin/stratum-bridge
COPY config.default.yaml /app/config.default.yaml
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod 0755 /app/entrypoint.sh /usr/local/bin/stratum-bridge

USER 1000:1000
WORKDIR /data

# Stratum ports (low / medium / high difficulty) and the web dashboard
EXPOSE 5555 5556 5557 3030

ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]

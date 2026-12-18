# ZKas full node (kaspad from firecash/zkas-rusty) for umbrelOS
ARG ZKAS_REF=zkas-v1.0.14

FROM rust:1-bookworm AS builder
ARG ZKAS_REF
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      protobuf-compiler libprotobuf-dev clang libclang-dev pkg-config libssl-dev git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --depth 1 --branch "${ZKAS_REF}" https://github.com/firecash/zkas-rusty.git .
RUN cargo build --release --locked -p kaspad --bin kaspad \
 && strip target/release/kaspad

# ---------------------------------------------------------------------------
FROM debian:bookworm-slim
ARG ZKAS_REF
LABEL org.opencontainers.image.title="zkas-node" \
      org.opencontainers.image.description="ZKas full node (zkas-rusty kaspad), packaged for umbrelOS" \
      org.opencontainers.image.source="https://github.com/firecash/zkas-rusty" \
      org.opencontainers.image.version="${ZKAS_REF}"
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3 tini \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown 1000:1000 /data
COPY --from=builder /src/target/release/kaspad /usr/local/bin/zkas-kaspad
USER 1000:1000
WORKDIR /data
# 16810 gRPC (other containers only, never published), 16811 P2P
EXPOSE 16810 16811
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/zkas-kaspad"]
CMD ["--yes", "--appdir=/data", "--utxoindex", "--disable-upnp", "--rpclisten=0.0.0.0:16810", "--listen=0.0.0.0:16811"]

# ZKas + Kaspa dual (merged) mining Stratum bridge for umbrelOS
# Builds firecash/solo-dual-mode's bridge at a pinned commit, plus the patches
# in ./patches (dashboard extras and a KAS payout address setting).
ARG SOLO_DUAL_REF=6a11f378abe4169b6bd4cc7953edcbb5f958a1ea

FROM rust:1-bookworm AS builder
ARG SOLO_DUAL_REF
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      protobuf-compiler libprotobuf-dev clang libclang-dev pkg-config libssl-dev git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git init -q . \
 && git remote add origin https://github.com/firecash/solo-dual-mode.git \
 && git fetch -q --depth 1 origin "${SOLO_DUAL_REF}" \
 && git checkout -q FETCH_HEAD

COPY patches/ /patches/
WORKDIR /src/bridge-src

# The ZKas crates are pinned to one zkas-rusty commit, but Cargo.toml names it
# under zkas.info/code/rusty (a Radicle mirror) and Cargo.lock under its old
# GitLab home. Point both at the project's GitHub repository (same commit) so
# the build resolves exactly the locked versions.
RUN sed -i 's#https://zkas.info/code/rusty#https://github.com/firecash/zkas-rusty#g' Cargo.toml \
 && sed -i 's#git+https://gitlab.com/zkas-group/zkas-rusty#git+https://github.com/firecash/zkas-rusty#g' Cargo.lock \
 && ! grep -q 'zkas.info/code/rusty\|gitlab.com/zkas-group' Cargo.toml Cargo.lock
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
# Apply from the repository root: patch paths are relative to bridge-src, and
# git apply run inside a subfolder silently skips paths it sees as outside it.
RUN cd /src \
 && for p in /patches/*.patch; do echo "Applying $p"; git apply --verbose --directory=bridge-src "$p"; done \
 && grep -q 'id="mergedPayInput"' bridge-src/bridge/static/index.html \
 && grep -q 'fn save_merged_settings' bridge-src/bridge/src/prom.rs \
 && test -f bridge-src/bridge/static/js/merged-settings.js \
 && echo "Patches applied"

RUN cargo build --release --locked -p kaspa-stratum-bridge --bin stratum-bridge \
 && strip target/release/stratum-bridge

# ---------------------------------------------------------------------------
FROM debian:bookworm-slim
ARG SOLO_DUAL_REF
LABEL org.opencontainers.image.title="zkas-dual-bridge" \
      org.opencontainers.image.description="ZKas + Kaspa merged-mining Stratum bridge, packaged for umbrelOS" \
      org.opencontainers.image.source="https://github.com/firecash/solo-dual-mode" \
      org.opencontainers.image.revision="${SOLO_DUAL_REF}"
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3 tini \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /app /data && chown 1000:1000 /data
COPY --from=builder /src/bridge-src/target/release/stratum-bridge /usr/local/bin/stratum-bridge
COPY config.default.yaml /app/config.default.yaml
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod 0755 /app/entrypoint.sh /usr/local/bin/stratum-bridge
USER 1000:1000
WORKDIR /data
EXPOSE 5575 5576 5577 3030
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]

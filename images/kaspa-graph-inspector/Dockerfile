# Kaspa Graph Inspector (KGI) for umbrelOS
# Builds kaspa-live/kaspa-graph-inspector at a pinned commit, plus ./patches.
# The three KGI tiers (processing, api, web) are packed in a single image.

ARG KGI_REF=85da9f7227a49a34fa856cc02acaf79cb31dec87

FROM debian:bookworm-slim AS source
ARG KGI_REF
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q . \
 && git fetch -q --depth 1 https://github.com/kaspa-live/kaspa-graph-inspector.git "${KGI_REF}" \
 && git checkout -q FETCH_HEAD
COPY patches/ /patches/
RUN for p in /patches/*.patch; do echo "Applying $p"; git apply "$p" || exit 1; done

# ---------------------------------------------------------------------------
FROM golang:1.24-bookworm AS processing
WORKDIR /src
COPY --from=source /src/processing ./
RUN go mod download
RUN go build -ldflags="-s -w" -o /out/processing .

# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY --from=source /src/web/package.json /src/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=source /src/web ./
# The API is served by the same server, under /api
ENV REACT_APP_API_ADDRESS=/api \
    REACT_APP_EXPLORER_ADDRESS=https://explorer.kaspa.org \
    REACT_APP_KASPA_LIVE_ADDRESS=https://kaspa.live \
    GENERATE_SOURCEMAP=false
RUN npm run build

# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS api
WORKDIR /src
COPY --from=source /src/api/package.json /src/api/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=source /src/api ./
RUN npx tsc && npm prune --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim
ARG KGI_REF

LABEL org.opencontainers.image.title="kaspa-graph-inspector" \
      org.opencontainers.image.description="Kaspa Graph Inspector, packaged for umbrelOS" \
      org.opencontainers.image.source="https://github.com/kaspa-live/kaspa-graph-inspector" \
      org.opencontainers.image.licenses="ISC" \
      org.opencontainers.image.revision="${KGI_REF}"

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

COPY --from=source /src/LICENSE /app/LICENSE
COPY --from=processing /out/processing /app/processing/processing
COPY --from=source /src/processing/database/migrations /app/processing/database/migrations
COPY --from=api /src/package.json /app/api/package.json
COPY --from=api /src/node_modules /app/api/node_modules
COPY --from=api /src/dist /app/api/dist
COPY --from=web /src/build /app/web
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod 0755 /app/entrypoint.sh

ENV NODE_ENV=production API_PORT=8080 WEB_ROOT=/app/web
USER 1000:1000
EXPOSE 8080

ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
CMD ["web"]

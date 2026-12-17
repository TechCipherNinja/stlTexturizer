# Dashboard of the Rusty Kaspad app for umbrelOS
# The web page is elldeeone/kaspa-node-dashboard (MIT) at a pinned commit, plus ./patches.
# server.py replaces its backend, which does not work with current nodes.

ARG DASHBOARD_REF=6d1ef0fa25cdf6c5ab9bc60f37f91c412819ddfb

FROM debian:bookworm-slim AS source
ARG DASHBOARD_REF
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q . \
 && git fetch -q --depth 1 https://github.com/elldeeone/kaspa-node-dashboard.git "${DASHBOARD_REF}" \
 && git checkout -q FETCH_HEAD
COPY patches/ /patches/
RUN for p in /patches/*.patch; do echo "Applying $p"; git apply "$p" || exit 1; done

# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS web
WORKDIR /src
RUN npm install --no-audit --no-fund tailwindcss@3.4.17
COPY --from=source /src/frontend ./
RUN mkdir /out \
 && npx tailwindcss -i tailwind.css -o /out/tailwind.css --minify \
 && cp index.html dashboard.js theme.js custom.css themes.css kaspa-glow.png /out/

# ---------------------------------------------------------------------------
FROM python:3.13-slim-bookworm

LABEL org.opencontainers.image.title="kaspa-node-dashboard" \
      org.opencontainers.image.description="Dashboard of the Rusty Kaspad app for umbrelOS" \
      org.opencontainers.image.source="https://github.com/TechCipherNinja/stlTexturizer" \
      org.opencontainers.image.licenses="MIT"

RUN pip install --no-cache-dir aiohttp==3.14.5
COPY --from=source /src/LICENSE /app/LICENSE
COPY --from=web /out /app/web
COPY server.py /app/server.py

USER 1000:1000
EXPOSE 4321
CMD ["python", "-u", "/app/server.py"]

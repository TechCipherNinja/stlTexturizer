# Relief Carve for umbrelOS
# Python server (static files + AI depth) with the Depth Anything V2 Small model and the
# browser libraries baked in, so the app needs no internet access at run time.

# ---------------------------------------------------------------- browser libraries
FROM node:22-alpine AS vendor
WORKDIR /v
COPY vendor-package.json package.json
RUN npm install --no-audit --no-fund --omit=dev \
 && mkdir out \
 && cp node_modules/three/build/three.module.js out/ \
 && cp node_modules/three/examples/jsm/controls/OrbitControls.js out/ \
 && cp node_modules/fflate/esm/browser.js out/fflate.mjs \
 && cp node_modules/three/LICENSE out/three.LICENSE \
 && cp node_modules/fflate/LICENSE out/fflate.LICENSE

# ---------------------------------------------------------------- depth model
# Depth Anything V2 Small (Apache-2.0), ONNX export by onnx-community.
FROM alpine:3.22 AS model
ARG MODEL_URL=https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx
RUN apk add --no-cache curl \
 && curl -fL --retry 5 --retry-delay 5 -o /model.onnx "$MODEL_URL" \
 && size=$(stat -c %s /model.onnx) \
 && echo "model size: $size bytes" \
 && [ "$size" -gt 50000000 ]

# ---------------------------------------------------------------- app
FROM python:3.13-slim
ARG APP_VERSION=dev

LABEL org.opencontainers.image.title="relief-carve" \
      org.opencontainers.image.description="Image to CNC relief: STL for Fusion 360 and G-code for the Snapmaker Artisan" \
      org.opencontainers.image.source="https://github.com/TechCipherNinja/stlTexturizer" \
      org.opencontainers.image.version="${APP_VERSION}"

COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
 && useradd -u 1000 -m app \
 && mkdir -p /data /models \
 && chown 1000:1000 /data

COPY --from=model /model.onnx /models/depth-anything-v2-small.onnx
COPY server/ /app/server/
COPY web/ /app/web/
COPY --from=vendor /v/out/ /app/web/vendor/

ENV MODEL_PATH=/models/depth-anything-v2-small.onnx \
    DATA_DIR=/data \
    WEB_DIR=/app/web \
    PORT=8080 \
    APP_VERSION=${APP_VERSION} \
    PYTHONUNBUFFERED=1

USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=4)"
CMD ["python3", "/app/server/server.py"]

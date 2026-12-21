# Relief Carve for umbrelOS
# Python server (static files + AI depth) with the Depth Anything 3 Mono-Large and V2 Small
# models and the browser libraries baked in, so the app needs no internet access at run time.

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

# ---------------------------------------------------------------- depth models
# Depth Anything V2 Small (Apache-2.0), ONNX export by onnx-community: the fast model.
FROM alpine:3.22 AS model-da2
ARG DA2_URL=https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx
RUN apk add --no-cache curl \
 && curl -fL --retry 5 --retry-delay 5 -o /model.onnx "$DA2_URL" \
 && size=$(stat -c %s /model.onnx) \
 && echo "DA2 small: $size bytes" \
 && [ "$size" -gt 50000000 ]

# Depth Anything 3 Mono-Large (Apache-2.0), fp16 ONNX export (Apache-2.0) converted to
# fp32 here, because ONNX Runtime's CPU kernels are fast and complete in fp32. A quick
# inference check fails the build if the conversion is wrong.
FROM python:3.13-slim AS model-da3
ARG DA3_URL=https://huggingface.co/Jens-Duttke/Depth-Anything-3-MONO-ONNX/resolve/main/da-v3-mono-large_fp16_opset21_optimized.onnx
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt onnx==1.24.0
COPY server/fp16_to_fp32.py /tmp/fp16_to_fp32.py
RUN curl -fL --retry 5 --retry-delay 5 -o /tmp/da3_fp16.onnx "$DA3_URL" \
 && size=$(stat -c %s /tmp/da3_fp16.onnx) \
 && echo "DA3 mono large fp16: $size bytes" \
 && [ "$size" -gt 300000000 ] \
 && mkdir /out \
 && python3 /tmp/fp16_to_fp32.py /tmp/da3_fp16.onnx /out/da3-mono-large.onnx \
 && rm /tmp/da3_fp16.onnx \
 && python3 -c "import numpy as np, onnxruntime as ort, time; \
s = ort.InferenceSession('/out/da3-mono-large.onnx', providers=['CPUExecutionProvider']); \
i = s.get_inputs()[0]; o = s.get_outputs()[0]; print('input', i.name, i.type, i.shape, 'output', o.name, o.shape); \
x = np.random.RandomState(0).randn(1, 3, 252, 252).astype(np.float32); t = time.time(); \
y = s.run(None, {i.name: x})[0]; print('check', y.shape, float(np.nanmin(y)), float(np.nanmax(y)), '%.1fs' % (time.time() - t)); \
assert np.isfinite(y).mean() > 0.99 and y.size == 252 * 252" \
 && chmod -R a+rX /out \
 && ls -la /out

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

COPY --from=model-da2 /model.onnx /models/depth-anything-v2-small.onnx
COPY --from=model-da3 --chmod=0644 /out/ /models/
COPY server/ /app/server/
COPY web/ /app/web/
COPY --from=vendor /v/out/ /app/web/vendor/

ENV MODEL_DIR=/models \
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

# ── Stage 1: fetch the JS libraries the app otherwise loads from jsDelivr ──
FROM node:22-alpine AS vendor
WORKDIR /v
# Keep these versions in sync with index.html, js/threeCompat.js,
# js/stepWorker.js and docker/vendor.sh.
RUN npm pack three@0.170.0 fflate@0.8.2 meshstep@0.1.0 >/dev/null \
 && for p in three fflate meshstep; do mkdir -p out/$p && tar xzf $p-*.tgz -C out/$p --strip-components=1; done \
 && rm -rf out/three/src out/three/examples/fonts out/three/examples/models out/three/examples/textures

# ── Stage 2: assemble the web root and point it at the local copies ──
FROM alpine:3 AS site
WORKDIR /site
COPY index.html changelog.html style.css logo.png logo.svg ./
COPY js/ js/
COPY textures/ textures/
COPY assets/ assets/
COPY --from=vendor /v/out/ vendor/
COPY docker/vendor.sh /vendor.sh
RUN sh /vendor.sh

# ── Stage 3: serve ──
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=site /site/ /usr/share/nginx/html/
EXPOSE 80

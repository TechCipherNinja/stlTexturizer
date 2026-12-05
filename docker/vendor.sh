#!/bin/sh
# Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
# SPDX-License-Identifier: AGPL-3.0-only
#
# Self-hosted build: rewrite the jsDelivr CDN URLs in the app to the copies of
# three.js, fflate and meshStep that the Docker build bundles under /vendor/,
# so the app needs no internet access at runtime (e.g. on an Umbrel server).
# Run from the web root after the vendor/ folder is in place. Fails loudly if
# a URL it expects is missing, so an upstream version bump is noticed.
set -eu

THREE_VER=0.170.0
FFLATE_VER=0.8.2
MESHSTEP_VER=0.1.0

check() { grep -q "$1" "$2" || { echo "vendor.sh: '$1' not found in $2 — update the versions in docker/vendor.sh and the Dockerfile" >&2; exit 1; }; }

check "three@${THREE_VER}" index.html
check "fflate@${FFLATE_VER}" index.html
check "three@${THREE_VER}" js/threeCompat.js
check "meshstep@${MESHSTEP_VER}/+esm" js/stepWorker.js

sed -i \
  -e "s|https://cdn.jsdelivr.net/npm/three@${THREE_VER}/|/vendor/three/|g" \
  -e "s|https://cdn.jsdelivr.net/npm/fflate@${FFLATE_VER}/|/vendor/fflate/|g" \
  -e '/<link rel="preconnect" href="https:\/\/cdn.jsdelivr.net"/d' \
  index.html
sed -i "s|https://cdn.jsdelivr.net/npm/three@${THREE_VER}/|/vendor/three/|g" js/threeCompat.js
sed -i "s|https://cdn.jsdelivr.net/npm/meshstep@${MESHSTEP_VER}/+esm|/vendor/meshstep/dist/index.js|g" js/stepWorker.js

if grep -rn "cdn.jsdelivr.net" index.html js/; then
  echo "vendor.sh: CDN references remain (listed above)" >&2; exit 1
fi
test -f vendor/three/build/three.module.js
test -f vendor/fflate/esm/browser.js
test -f vendor/meshstep/dist/index.js
echo "vendor.sh: all CDN references now point to /vendor/"

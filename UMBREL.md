# BumpMesh on Umbrel

This branch packages BumpMesh as an Umbrel community app. Everything runs on your
Umbrel: three.js, fflate and meshStep are bundled into the image at build time, so
the page makes no requests to outside sites (the old version loaded them from
the jsDelivr CDN).

## What changed in this fork

- New logo (`logo.svg`, `logo.png`, `assets/logo_big.png`); the CNC Kitchen byline is gone
- Removed the donation / store popup shown on export, the store / PayPal / Ko-fi
  banner and the donation line in *License & Terms*
- *Imprint & Privacy* (CNC Kitchen's address and hosting notice) replaced by a
  short *Privacy* note that fits a self-hosted copy
- `Dockerfile` bundles the JS libraries and rewrites the CDN URLs (`docker/vendor.sh`)
- Umbrel community app store: `umbrel-app-store.yml` + `maker-bumpmesh/`
- GitHub Actions workflow that builds a multi-arch image (amd64 + arm64) to GHCR

The AGPL-3.0 license, the copyright headers and the link to the source code are
kept, as the license requires.

## Setup (one time)

1. Create a fork or a new repo on GitHub called `stlTexturizer` and push this branch
   (`umbrel`) to it.
2. Run `./set-github-user.sh <your-github-username>`, then commit and push.
3. On GitHub, open **Actions** and check that *Build Umbrel image* ran (it runs on
   every push to `umbrel`). It publishes `ghcr.io/<you>/bumpmesh:1.5.2`.
4. On GitHub, open your profile → **Packages** → `bumpmesh` → *Package settings* and
   set visibility to **Public**, so Umbrel can pull it without logging in.
5. In umbrelOS, open the **App Store** → `…` menu (top right) → **Community App
   Stores**, paste `https://github.com/<you>/stlTexturizer` and click **Add**.
6. Open the *Maker* store and install **BumpMesh**. It opens at
   `http://umbrel.local:8742`.

## Updating

Pull upstream changes into this branch, bump `version` in
`maker-bumpmesh/umbrel-app.yml` and the image tag in
`maker-bumpmesh/docker-compose.yml` to the new `APP_VERSION` from `js/version.js`,
and push. If upstream changes the three.js / fflate / meshStep versions, update
them in `Dockerfile` and `docker/vendor.sh`; the build fails with a clear message if they no longer match.

## Run without Umbrel

    docker compose up -d --build     # http://localhost:8080

# Support Fins for umbrelOS

Bakes breakaway support fins into STL and 3MF parts, in your browser. Packages
[gittrahan/support-fins](https://github.com/gittrahan/support-fins) (MIT) at a pinned
release. The app is static files (three.js, Manifold and the STEP importer are vendored
upstream), so the image is just nginx serving them; models never leave the browser.

```
 browser ──▶ Umbrel app_proxy (port 8731) ──▶ nginx :8080 (static files)
```

## What's in here

| Path | Purpose |
|---|---|
| `maker-support-fins/` | The Umbrel app: `umbrel-app.yml`, `docker-compose.yml`, icon, screenshots |
| `images/support-fins/` | Dockerfile, patches, smoke test and pinned version |
| `.github/workflows/support-fins.yml` | Builds, tests and publishes the multi-arch (amd64 + arm64) image to GHCR |

## Install on Umbrel

1. Merge to `main`, then wait for **Actions → Build support-fins image** to finish.
2. In GitHub, open **Packages → support-fins → Package settings** and set the
   visibility to **Public**, otherwise Umbrel can't pull it.
3. On Umbrel: App Store → ⋯ → Community App Stores → open the **Maker** store →
   install **Support Fins**.

## What the patch changes

`patches/0001-umbrel-drop-plugins-github-kofi.patch`:

- Removes the **Plugins** download menu (and `web/ui/plugins.js`, which called the GitHub API).
- Removes the **GitHub** and **Ko-fi** buttons from the top bar, and the Ko-fi line on the
  welcome screen.
- Fixes `web/ui/calibrate.js`, which closed the Plugins menu when Calibrate opened.

Left as upstream: the "See all releases" link under What's new, the Calibrate menu's
"Full guide" link and "Something didn't get supported?" (opens a GitHub issue).

## Updating

Set `SF_REF` (an upstream commit or release tag's commit) and `IMAGE_TAG` in
`version.env`, check the patch still applies, then update the image tag in
`maker-support-fins/docker-compose.yml` and `version` in `umbrel-app.yml`.

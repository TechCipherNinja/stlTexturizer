# Kaspa Graph Inspector for umbrelOS

Watch the Kaspa blockDAG live, drawn from the **Rusty Kaspad** node you already run on
Umbrel. Packages [kaspa-live/kaspa-graph-inspector](https://github.com/kaspa-live/kaspa-graph-inspector) (ISC).

```
 Rusty Kaspad (Umbrel app) ──gRPC:16110──▶ processing ──▶ postgres ──▶ web + API :8080 ──▶ Umbrel app tile (port 5581)
```

## What's in here

| Path | Purpose |
|---|---|
| `maker-kaspa-graph-inspector/` | The Umbrel app: `umbrel-app.yml`, `docker-compose.yml`, `data/` |
| `images/kaspa-graph-inspector/` | Dockerfile, entrypoint and patches for the image |
| `.github/workflows/kaspa-graph-inspector.yml` | Builds, tests and publishes the multi-arch (amd64 + arm64) image to GHCR |

## Install on Umbrel

1. Merge to `main`, then wait for **Actions → Build kaspa-graph-inspector image** to finish.
2. In GitHub, open **Packages → kaspa-graph-inspector → Package settings** and set the
   visibility to **Public**, otherwise Umbrel can't pull it.
3. On Umbrel: App Store → ⋯ → Community App Stores → open the **Maker** store →
   install **Kaspa Graph Inspector**. It requires the Rusty Kaspad app.

The first start loads the last hour of blocks (about 36,000) and shows a progress bar.

## What the patch changes

- **Themes:** a Theme menu switches between Dark (default), Light and Kaspa without reloading.
  The choice is saved in the browser. `?theme=kaspa` in the address also works.
- **History limit:** upstream loads everything since the pruning point and never deletes
  anything, which adds about 1.5 GB a day. Here only the last `HISTORY_HOURS` hours are
  loaded, and older blocks are deleted every 5 minutes.
- **Sync status:** a banner shows when the node is unreachable, still syncing, or how many
  blocks are loaded so far. API: `/api/syncStatus`
- **Single origin:** one server provides the UI and its API (under `/api`), so it works behind
  Umbrel's login on any hostname. Fonts are bundled instead of loaded from Google.
- **Robustness:** waits for the node instead of crashing, restarts cleanly when the node
  restarts, keeps refreshing after a failed request, and keeps its logs small.
- **Speed:** indexed queries when looking at a past DAA score or block.

The only outside link is "More details on Kaspa Block Explorer" in the block panel, which
opens explorer.kaspa.org if you click it.

## Settings

In `docker-compose.yml`, service `processing`:

- `HISTORY_HOURS`: hours of history to load and keep (default `1`). `0` restores
  the upstream behavior: everything since the pruning point, never deleted.

## Updating

`version.env` holds `KGI_REF` (upstream commit) and `IMAGE_TAG`. Bump them, and use the same
tag for both `image:` lines in `docker-compose.yml` and for `version:` in `umbrel-app.yml`.
For changes to the app files only, bump just `version:`.
If upstream changes the patched files, the patch may need refreshing. Pull requests build and
test the image without publishing it.

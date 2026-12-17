# Rusty Kaspad for umbrelOS (Maker store)

Runs the Kaspa full node **v2.3.0** with a dashboard that has Dark, Light and Kaspa themes.
Based on [elldeeone's Umbrel app](https://github.com/elldeeone/umbrel-community-app-store/tree/master/elldeeone-kas-rusty-kaspad)
and [dashboard](https://github.com/elldeeone/kaspa-node-dashboard) (MIT). The node is the
[kaspanet/rusty-kaspad](https://hub.docker.com/r/kaspanet/rusty-kaspad) image, unmodified.

| Path | Purpose |
|---|---|
| `maker-rusty-kaspad/` | The Umbrel app |
| `images/kaspa-node-dashboard/` | Dashboard image: `server.py` and the patch for the web page |
| `.github/workflows/kaspa-node-dashboard.yml` | Builds, tests and publishes the image (amd64 + arm64) |

## Install on Umbrel

1. Merge to `main`, then wait for **Actions → Build kaspa-node-dashboard image** to finish.
2. In GitHub, open **Packages → kaspa-node-dashboard → Package settings** and set the
   visibility to **Public**, otherwise Umbrel can't pull it.
3. On Umbrel, **stop the official Rusty Kaspad app**. Both apps use ports 16110, 16111, 17110
   and 18110, so the install fails while it is running.
4. App Store → ⋯ → Community App Stores → **Maker** → install **Rusty Kaspad (Maker)**.
5. Either let it sync from scratch (a few hours) or move the data, see below.
6. **Restart the Kaspa Stratum Bridge app.** It looks up the node's address only when it starts.

Keep the official app installed but stopped until you are happy with this one.

## Moving the data

This moves the blockchain data of the official app, so the node doesn't have to download it
again. v2.3.0 opens v2.1.0 data directly and then rebuilds its UTXO index, which takes a while.
The official app will have to sync from scratch if you go back to it.

1. Install this app as above, then **stop both** Rusty Kaspad apps.
2. Open Umbrel's terminal (Settings → Advanced settings → Terminal → umbrelOS) and run:

   ```sh
   cd ~/umbrel/app-data
   sudo docker ps --format '{{.Names}}' | grep kaspad_kaspad && echo "STOP: a node is still running"
   sudo mv maker-rusty-kaspad/data/app maker-rusty-kaspad/data/app-new
   sudo mv rusty-kaspad/data/app maker-rusty-kaspad/data/app
   sudo mkdir rusty-kaspad/data/app
   ```

   If you moved an app's data to another drive, use that location instead.
3. Start this app. Once it runs fine, delete `maker-rusty-kaspad/data/app-new`.

## Other apps

The node also answers to the official app's container name (`rusty-kaspad_kaspad_1`), so Kaspa
Stratum Bridge and Kaspa Graph Inspector work without changes. The app declares
`implements: rusty-kaspad`, so Umbrel accepts it where an app requires Rusty Kaspad.

## What changed compared to the original app

- Node v1.0.1 → v2.3.0, with the UTXO index on (the Stratum app needs it for wallet balances).
- The node runs directly instead of through a logging script, so it receives Umbrel's stop
  signal and shuts down cleanly.
- New dashboard backend, as the original one can't stay connected to current nodes. It only
  talks to your node, where the original also queried api.kaspa.org.
- Themes, and styles built into the image instead of loaded from a CDN.
- Fixed on the page: "UTXO Indexed" always said No, the network always said Unknown, and
  text chosen by other peers was inserted into the page unfiltered.

## Updating the node

Change the `kaspad` image tag and digest in `docker-compose.yml`, and `version:` in
`umbrel-app.yml`. The dashboard image only needs a new `IMAGE_TAG` when it changes itself.

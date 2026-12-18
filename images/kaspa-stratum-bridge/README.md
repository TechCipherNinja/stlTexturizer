# Kaspa Stratum Bridge for umbrelOS

Solo-mine Kaspa to the **Rusty Kaspad** node you already run on Umbrel, using the
official Stratum bridge that ships inside rusty-kaspa (`bridge/`, beta upstream).

```
 ASIC / GPU miner ──stratum:5555-5557──▶ Kaspa Stratum Bridge ──gRPC:16110──▶ Rusty Kaspad (Umbrel app)
                                         └─ web dashboard :3030 ──▶ Umbrel app tile (port 5580)
```

## What's in here

| Path | Purpose |
|---|---|
| `maker-kaspa-stratum/` | The Umbrel app: `umbrel-app.yml`, `docker-compose.yml`, `data/` |
| `images/kaspa-stratum-bridge/` | Dockerfile, entrypoint and default config for the bridge image |
| `.github/workflows/kaspa-stratum-bridge.yml` | Builds a multi-arch (amd64 + arm64) image and pushes it to GHCR |

## Install on Umbrel

1. Merging to `main` builds `ghcr.io/techcipherninja/kaspa-stratum-bridge:v2.1.0`
   (amd64 + arm64, first build ~20-40 min). You can also run it from
   **Actions → Build kaspa-stratum-bridge image → Run workflow**.
2. In GitHub, open **Packages → kaspa-stratum-bridge → Package settings** and set
   visibility to **Public**, otherwise Umbrel can't pull it.
3. On Umbrel: App Store → ⋯ → Community App Stores → refresh the **Maker** store →
   install **Kaspa Stratum Bridge**. It requires the Rusty Kaspad app.

## Connect a miner

| Port | Starting difficulty | For |
|---|---|---|
| 5555 | 4 | CPU, GPU, small miners |
| 5556 | 1024 | small ASICs (KS0 / KS1 class) |
| 5557 | 8192 | large ASICs (KS3 / KS5 class) |

- **Pool URL:** `stratum+tcp://<umbrel-ip>:5556` (pick the port above)
- **Worker / user:** `kaspa:qr...yourAddress.rig1`
- **Password:** `x`

Vardiff is on, so difficulty adjusts per miner from that starting point.
The bridge holds off sending work until the node reports synced. Watch the
app's logs or dashboard after a fresh node install.

## Dashboard extras

The image applies `patches/` on top of upstream rusty-kaspa:

- **Hashrate chart:** total hashrate is sampled once a minute and kept for 7 days
  (`hashrate_history.json` in the app's data folder, so it survives restarts).
  Pick 1H / 6H / 24H / 7D. When a wallet search is active, the chart shows only
  that wallet's workers. API: `/api/hashrate_history?hours=24&wallet=kaspa:...`
- **Wallet balance:** searching a full `kaspa:` address shows its complete balance,
  read from your Rusty Kaspad node's UTXO index. API: `/api/balance?address=kaspa:...`
- **USD value:** the balance also shows its value in USD. Your browser fetches the
  KAS price from api.kaspa.org (CoinGecko as a fallback) once a minute; the wallet
  address is never sent to either service.
- **KAS Market chart:** the Metrics panel shows the KAS/USD price trend over
  1D / 7D / 30D, with the change, low and high. The browser fetches it from
  CoinGecko's free keyless API and caches each range (5 min / 30 min / 1 h) to
  stay inside the free rate limit.
- **Worker charts:** the chart button in a worker's row opens a card above the
  table with that worker's hashrate, shares per minute (accepted / stale / invalid)
  and vardiff difficulty over 1H / 6H / 24H. The bridge records every worker once a
  minute and keeps 24 hours in `worker_history.json` in the data folder.
  API: `/api/worker_history?instance=..&worker=..&wallet=..&hours=6`
- **Layout:** Workers sits right under Hashrate; the Download CSV buttons are hidden.
- **Themes:** a Theme menu in the top bar switches between Dark, Light and Kaspa.
  The choice is saved in the browser. Each theme sets `color-scheme`, so dropdowns,
  scrollbars and inputs match on Windows and macOS.
- **Best difficulty:** every accepted share's actual difficulty is computed on the
  node's scale (2^255 / hash), so it compares directly with the network difficulty
  (a share at or above it is a block). The panel shows the best this round (a round
  ends when a block found by this bridge is confirmed), its % of the network
  difficulty, each new best over time, the best per worker, and the last rounds.
  Saved to `best_difficulty.json` in the data folder.
  API: `/api/best_difficulty?wallet=kaspa:...`

## Config

On first start the default config is copied to the app's data folder
(`~/umbrel/app-data/maker-kaspa-stratum/data/config.yaml`). Edit it there or
from the web dashboard. `kaspad_address` is rewritten at every start to the
Rusty Kaspad container's current IP; everything else is kept.

## Solo bridge vs. a full pool

This is a **solo** bridge. Each miner's own address gets the full block reward
whenever that miner finds a block, and nothing passes through a shared wallet.
A real pool (shared rewards, PPLNS/PPS payouts) also needs a hot wallet holding
keys, share accounting in a database, and a payout job. That's a much bigger
and riskier build, and it's only worth it if other people mine to you.

## Updating

Versions live in `images/kaspa-stratum-bridge/version.env`:
`RUSTY_KASPA_REF` (upstream tag, match Rusty Kaspad on Umbrel) and `IMAGE_TAG`
(the tag pushed to GHCR). Bump them, and use the same tag for `image:` in
`docker-compose.yml` and `version:` in `umbrel-app.yml`. If a new upstream tag
changes the dashboard files, the patch may need refreshing. Pull requests build
the image as a check without publishing it.

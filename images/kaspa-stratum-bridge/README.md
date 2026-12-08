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

When Umbrel updates Rusty Kaspad, run the workflow with the matching
`rusty_kaspa_ref` tag, then bump `image:` in `docker-compose.yml` and `version:` in
`umbrel-app.yml`.

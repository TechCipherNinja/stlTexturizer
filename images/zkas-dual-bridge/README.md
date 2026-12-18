# ZKas Dual Mining for umbrelOS

Merge-mine **ZKas** and **Kaspa** with the same kHeavyHash work. The app
`maker-zkas-dual-mining` runs two containers and uses the Rusty Kaspad app
(Maker store, or the official one) for the Kaspa side:

```
 ASIC / GPU ──stratum:5575-5577──▶ dual bridge ──gRPC:16810──▶ ZKas node (this app)
                                    │                        P2P 16811
                                    └──gRPC:16110──▶ Kaspa node (Rusty Kaspad app)
              dashboard :3030 ──▶ Umbrel app tile (port 5583)
```

| Path | Purpose |
|---|---|
| `maker-zkas-dual-mining/` | Umbrel app: `umbrel-app.yml`, `docker-compose.yml`, `data/` |
| `images/zkas-node/` | ZKas full node (`kaspad` from [firecash/zkas-rusty](https://github.com/firecash/zkas-rusty), tag in `version.env`) |
| `images/zkas-dual-bridge/` | Bridge from [firecash/solo-dual-mode](https://github.com/firecash/solo-dual-mode) (commit in `version.env`) plus `patches/` |
| `.github/workflows/zkas-node.yml`, `zkas-dual-bridge.yml` | Multi-arch image builds; pull requests compile only |

## How merged mining works here

- Miners log in with their own `zkas:` address: `zkas:ADDRESS.WORKER`.
- The bridge takes a parent block template from the Kaspa node, commits the
  ZKas block into its coinbase (the bound `ZKM1` form required since mainnet
  DAA 6,983,500), and sends miners that parent.
- A share that clears the ZKas target is a ZKas block, paid straight to the
  finding miner's `zkas:` address as a shielded note.
- A share that also clears the (much harder) Kaspa target is a Kaspa block.
  Its KAS reward goes to the **KAS payout address** set in the dashboard.
- With no KAS payout address set, or the Kaspa node unreachable at start, the
  bridge mines ZKAS only.

## Setting the KAS payout address

Dashboard → **Metrics** → **Merged mining**: enter a `kaspa:` address and
press Save. The bridge writes `merged_kaspa_pay_address` into
`~/umbrel/app-data/maker-zkas-dual-mining/data/bridge/config.yaml` and
restarts (about 5 seconds; miners reconnect on their own). The save request
needs a header that only the dashboard's own script sends, and the dashboard
itself sits behind Umbrel's login.

## Dashboard extras (`patches/`)

The same additions as the Kaspa Stratum Bridge, adapted to two chains:

- Hashrate chart (1H / 6H / 24H / 7D), per-worker charts, Workers panel
  right under Hashrate, Download CSV buttons hidden.
- Best Difficulty: each share's difficulty on the ZKas node's scale against
  the ZKas network difficulty. A round ends at each ZKas block.
- Wallet balance: a `kaspa:` address (KAS search) shows its full balance from
  your Kaspa node, with its USD value. A `zkas:` address shows a note instead,
  because ZKas balances are shielded and can't be read from the chain.
- KAS market chart (CoinGecko), Dark / Light / Kaspa themes, aligned panels.

## Updating

- Node: bump `ZKAS_REF` / `IMAGE_TAG` in `images/zkas-node/version.env`, and
  `image:` for `node` in the compose file.
- Bridge: bump `SOLO_DUAL_REF` / `IMAGE_TAG` in
  `images/zkas-dual-bridge/version.env`, and `image:` for `bridge`. A new
  upstream commit may need the patch refreshed.
- Bump `version:` in `umbrel-app.yml` so Umbrel offers the update.

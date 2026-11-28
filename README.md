# VERUM

**What's real on QIE.** Real users, on the record.

Verum is a public traction ledger for QIE mainnet projects. A team registers its contract addresses in one
wallet transaction. Verum indexes every interaction from the QIE explorer and computes **Recorded** (raw) and
**Verum** (organic) usage, filtering bots, the team's own wallets and wash patterns. It then publishes a
shareable dashboard, a README badge and **Seals**: hashed daily metric checkpoints written to a registry
contract on QIE mainnet.

> QIE Blockchain Hackathon 3.0 (Mainnet Edition) · Track 5: Developer Infrastructure & Tooling

**Live:** [verum-navy.vercel.app](https://verum-navy.vercel.app) · API [verum.up.railway.app](https://verum.up.railway.app/v1/chain/pulse)

**Status:** Day 9. Indexer, metrics, public API, the web app (landing with the live WebGL scene, leaderboard,
dashboard, peek, API docs, register/claim) and the attester (daily Seals, milestone marks) run against QIE mainnet data.
`VerumRegistry` is live and verified on QIE mainnet at `0xF5B151fCcf3C4b79345643f634f29A584d461390` (deployed 27 Nov,
block 12,205,932). Registrations, Seals and milestones go there.

| Network | VerumRegistry |
|---|---|
| Testnet (1983) | [`0xF5B151fCcf3C4b79345643f634f29A584d461390`](https://testnet.qie.digital/address/0xF5B151fCcf3C4b79345643f634f29A584d461390) (verified) |
| Mainnet (1990) | [`0xF5B151fCcf3C4b79345643f634f29A584d461390`](https://mainnet.qie.digital/address/0xF5B151fCcf3C4b79345643f634f29A584d461390) (verified) |

---

## Architecture

```
            ┌──────────────────────────── QIE mainnet (chain 1990) ────────────────────────────┐
            │  Blockscout explorer API (v1 + v2)   JSON-RPC rpc1..5   Oracles   QUSDC   Registry │
            └───────────────▲──────────────────────────▲────────────────▲──────────────▲───────┘
                            │ txlist / logs / counters  │ eth_call        │ events        │ attest()
                     ┌──────┴──────────────────────────┴─────────────────┴──────┐         │
                     │  worker (Node 20, TypeScript)                            │─────────┘
                     │  • backfill + incremental sync (cron 2 min)              │
                     │  • metrics rollups (cron 10 min)                         │
                     │  • daily snapshot attester (cron 00:05 UTC)              │
                     │  • registry event listener                               │
                     └──────────────┬───────────────────────────────────────────┘
                                    │ SQL
                              ┌─────▼─────┐
                              │ Postgres  │
                              └─────▲─────┘
                     ┌──────────────┴──────────────┐
                     │ api (Hono on Node)          │  /v1/*  public JSON, cached 60 s
                     └──────────────▲──────────────┘
                     ┌──────────────┴──────────────┐
                     │ web (Vite + React + TS)     │
                     └─────────────────────────────┘
```

## Repository layout

| Path | What |
|---|---|
| `contracts/` | Foundry project: `VerumRegistry.sol`, tests, deploy script |
| `worker/` | Indexer, rollups, attester, registry listener |
| `api/` | Hono routes (`/v1/*`, `/badge/:slug.svg`) |
| `web/` | React app |
| `packages/shared/` | Chain config, known addresses, metric definitions, zod schemas |

## Getting started

Requirements: Node ≥ 20, pnpm, [Foundry](https://getfoundry.sh).

```sh
pnpm install
cp .env.example .env          # fill in DATABASE_URL, ATTESTER_PK, …
git submodule update --init   # contracts/lib/forge-std

pnpm typecheck                # strict TS across all packages
pnpm test                     # shared unit tests + forge tests
pnpm dev:web | dev:api | dev:worker
```

### Worker (indexer)

```sh
pnpm --filter @verum/worker migrate                         # apply worker/migrations/*.sql
pnpm --filter @verum/worker track <0x…|qie1…> [--project <slug> --name "Name"] [--label x]
pnpm --filter @verum/worker start --once                    # sync (waits for backfills), prices, rollup
pnpm --filter @verum/worker start                           # sync every 2 min; prices + rollup every 10 min
pnpm --filter @verum/worker rollup [--force]                # prices + metrics only (--force: even if unchanged)
```

All explorer calls go through one client: at most 3 req/s globally, 3 retries with jittered exponential
backoff, 30 s timeout, one log line per request. Pages start at 10,000 rows. On a timeout or 5xx the page
halves (down to 500) and the same block is read again, then grows back once the explorer recovers. New contracts backfill first (max 2 at once). After that,
each pass re-reads the last 20 blocks inside a single transaction to absorb re-orgs. The top-level senders of
internal transactions come from batched JSON-RPC calls spread across rpc1–5.

### Contracts

```sh
cd contracts
forge build && forge test
# testnet first (chain 1983), then mainnet (chain 1990). Use a keystore, not a raw key.
# PowerShell (run inside contracts/):
$env:ATTESTER_ADDRESS = "0x…"
forge script script/DeployVerumRegistry.s.sol --rpc-url qie_testnet --account verum-deployer `
  --broadcast --verify --verifier blockscout --verifier-url https://testnet.qie.digital/api/
```

Forge reads `.env` only from `contracts/`, so set `ATTESTER_ADDRESS` in the shell. The testnet faucet wants
the deployer's native `qie1…` address. It's the same account as the `0x…` one, so convert it with
`toQieBech32` from `@verum/shared`.

QIE supports the **Shanghai** EVM (PUSH0) but **not Cancun** (TSTORE/MCOPY), so `foundry.toml` pins
`evm_version = "shanghai"`.

## QIE network

| | Mainnet | Testnet (dev only) |
|---|---|---|
| Chain ID | `1990` | `1983` |
| RPC | `https://rpc{1..5}mainnet.qie.digital/` | `https://rpc1testnet.qie.digital/` |
| Explorer (Blockscout) | https://mainnet.qie.digital | https://testnet.qie.digital |

Known mainnet contracts (all in [`packages/shared/addresses.ts`](packages/shared/addresses.ts)): QIE Oracles
(7 AggregatorV3 feeds), QUSDC `0x3F43…5DA5`, QIEDEX router `0x08cd…53Ef` / factory `0x8E23…398C`, WQIE `0x0087…9139`.

### QIE Wallet

Detected via EIP-6963 (`rdns: me.qiewallet`), falling back to `window.qie`. `isMetaMask` is never used to
identify it. `accountsChanged([])` means disconnected. Testnet needs the in-wallet testnet toggle; otherwise a
chain switch fails with `4902`. QIE ID names are a stretch goal because there's no public resolver.

## Metric definitions

The source of truth is [`packages/shared/metrics.ts`](packages/shared/metrics.ts). The worker, the API docs
page and the dashboard all read from it.

- **Unique wallets**: distinct `from_addr` on ext txs to the project's contracts, plus distinct `from_addr` on int txs where the top-level tx sender is an EOA. Token transfers *to* the contract count the sender.
- **DAU / WAU / MAU**: rolling 1 / 7 / 30-day unique wallets (raw and organic).
- **New vs returning**: a wallet is new on its first day with the project.
- **Retention Dn**: share of a cohort's wallets active again on day 1 (D1), days 7–13 (D7), days 30–36 (D30).
- **Volume**: sum of native `value` (QIE → USD at that day's price) + QUSDC token amounts.
- **Success rate**: successful txs / all txs.
- **Concentration**: share of txs from the top 10 wallets.

How these are computed for multi-contract projects (tx count, inflow volume, day prices, the 30-day score
window, cohort basis) is listed in `IMPLEMENTATION_NOTES` in the same file. Every metric has a test
against real mainnet data, with expected values from independent SQL (`worker/test/metrics-mainnet.test.ts`).

### Organic filter

| Flag | Rule |
|---|---|
| `team` | Contract creator, project owner, or a self-declared team wallet |
| `bot` | ≥ 200 txs in any 24 h, or inter-tx interval CV < 0.1 over ≥ 50 txs, or ≥ 1,000 txs in any 7 days (catches keepers that pace themselves) |
| `burst` | ≥ 20 first-ever-tx wallets in the same 10-min window, all hitting this contract |
| `fresh_single` | Only chain activity ever is one tx to this project (soft flag) |

**Organic wallet** = not `team`, not `bot`, not `burst`.

### Verum score (0–100)

```
40·(organic/raw unique wallets) + 25·D7 retention + 20·(1 − top-10 wallet tx share) + 15·(1 − fresh_single share)
```

## Public API

Base URL `https://verum.up.railway.app`. JSON, CORS open, read-only, every response `{data, meta:{generated_at, price_source}}`. Errors are
`{error:{code, message}}`. The API only reads Postgres; the worker computes every number.

| Endpoint | |
|---|---|
| `GET /v1/projects?track=&sort=organic_wau\|growth_7d\|d7_retention\|verum_score&limit=50&cursor=` | Leaderboard |
| `GET /v1/projects/:slug` | Project, contracts (verification, ownership, sync), headline stats |
| `GET /v1/projects/:slug/metrics?range=7d\|30d\|90d\|all` | Daily rows: Recorded/Verum DAU, txs, success, volumes, day price |
| `GET /v1/projects/:slug/cohorts` | Organic retention cohorts (D1/D7/D30) |
| `GET /v1/projects/:slug/flags?flag=team\|bot\|burst\|fresh_single` | Flagged wallets with reasons |
| `GET /v1/projects/:slug/milestones` | Milestones, progress, 90-day clock |
| `GET /v1/projects/:slug/snapshots[/:date]` | Seals; one Seal includes the exact canonical string that was hashed |
| `GET /v1/projects/:slug/sync` | Backfill status and progress |
| `GET /v1/contracts/:address` | Which project tracks a contract (`project: null` if none); used by the omnibox |
| `GET /v1/projects/:slug/ownership-message?contract=` | The exact EIP-191 text a contract's creator signs to prove it belongs to the project |
| `POST /v1/ownership-proofs` | `{slug, contract, signature}`: the one write route. Verified against the creator, never cached, rate-limited |
| `GET /v1/chain/pulse` | Today's chain txs, real-activity share, QIE price, oracle health |
| `GET /v1/seals/latest?limit=12` | Newest on-chain Seals across all projects |
| `GET /v1/chain/activity` | Last 90 days of chain txs: total, known system (oracle bot), real; plus bot-flagged wallets |

GETs are cached 60 s (`/sync` 5 s). Run locally: `pnpm dev:api` (port 8787).

## Web app

Vite + React 18 + TypeScript, React Router, TanStack Query (60 s stale-while-revalidate), custom SVG charts
(`d3-scale` + `d3-shape`), CSS Modules on the §7.3 tokens, self-hosted Instrument Serif / Geist / Geist Mono.

| Route | |
|---|---|
| `/` | Omnibox (address or project name), live chain strip, Recorded vs Verum example, oracle health |
| `/explore` | Leaderboard: sort any column, filter by track, search; virtualized past 100 rows; cards on mobile |
| `/p/:slug` | Dashboard: KPIs, daily wallets chart (7d/30d/90d/all, table view), milestones, signals with reasons, retention heatmap, top methods, Seals with in-browser recompute, contracts |
| `/peek/:address` | Any address, straight from the explorer in the browser: last 10k txs, Recorded numbers only |
| `/api-docs` | Endpoints, metric definitions, organic filter, score formula, badge format |
| `/register`, `/claim/:slug` | One page: connect QIE Wallet, project details, contracts checked live on the explorer, team wallets, 3 milestones (presets), review, one `registerFull` signature |

```sh
pnpm dev:api    # http://localhost:8787
pnpm dev:web    # http://localhost:5173 (reads VITE_API_URL from .env)
```

Each route is its own lazy chunk; wagmi loads only for register/claim, Watch and creator signatures. The initial JS on `/` is ~95 KB gzip.

The landing page and the dashboard header sit on a live three.js scene (lazy, ~134 KB gzip, loaded after idle). New chain txs
rain onto a lattice: system and bot txs burn off in amber, the rest settle in verdigris onto a terrain shaped by daily
real chain activity (oracle bot subtracted, `/v1/chain/activity`). Without WebGL2, on low-power devices or under reduced
motion, a static SVG of the same terrain (generated at build time) is shown instead. GSAP + Lenis motion is landing-only
and lazy.

### README badge

```md
[![Verum WAU](https://verum.up.railway.app/badge/<slug>.svg)](https://verum-navy.vercel.app/p/<slug>)
```

`?metric=` takes `organic_wau` (default), `organic_mau`, `verum_score`, `cumulative_wallets`, `tx_count_30d`,
`usd_volume_30d` or `d7_retention`. A provisional score is always marked "provisional".

## QIE components used

- [ ] QIE Wallet: primary connect option
- [ ] QIE Oracles: QIE/USDT for USD volume, with staleness fallback; oracle health panel
- [ ] QUSDC: stablecoin volume per project
- [ ] Explorer / Blockscout: verification status, creator ownership proof
- [ ] `VerumRegistry` mainnet address: _TBD (verified on mainnet.qie.digital)_

## License

MIT

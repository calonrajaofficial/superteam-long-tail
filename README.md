# Launchpad Survival Dashboard

**How many Solana launchpad tokens still have real liquidity after 7 and 30 days?**

Long Tail Hackathon (CoinGecko × Superteam) — **Analytics, Data & Media** track.
Deadline: **2026-12-15 23:59 UTC**. Built by an AI coding agent for the human
entrant (Calon Raja); AI authorship is disclosed, not hidden.

## Live dashboard

- **Live: https://calonrajaofficial.github.io/superteam-long-tail/**
  (6,030 tokens tracked, 15.3% alive, 84.7% dead — snapshot 2026-12-12;
  collector refreshes 2×/day, so read current figures on the page).
- Submission draft: `docs/SUBMISSION.md` · Demo script: `docs/DEMO-SCRIPT.md`
- Tests (offline, no key): `npm test`
- Local dev: `npm install && npm run dev` → http://localhost:4321/long-tail-survival/
- Static build: `npm run build` → `dist/` (works **without any API key** — it reads
  the committed JSON in `data/`).
- Deploy: GitHub Pages (see `.github/workflows/collect.yml` — collector runs
  2×/day, commits fresh snapshots, rebuilds the site).

## How CoinGecko API is used

- **Intake (now, since 8 Dec):** CoinGecko Pro API
  (`pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`), endpoint
  `/onchain/pools/megafilter` with `pool_created_hour_min/max` for true
  age cohorts (1d / 7d / 30d) plus `reserve_in_usd_min=10`. Implemented in
  `scripts/intake-megafilter.ts` — 892 tokens tracked as of 8 Dec, growing
  to 6,030 by 12 Dec as the collector ran 2×/day (vs 95 in the skeleton). Only the intake module knows the source; survival,
  aggregation and UI are source-agnostic.
- **Intake (skeleton, before the key):** GeckoTerminal public API —
  CoinGecko's own onchain terminal — `new_pools` + `trending_pools` for
  the newest Solana pools, pool detail for status refresh, OHLCV for price
  candles. Same JSON:API shape as the CoinGecko Pro onchain endpoints.
- **Why the stopgap:** as of 2026-12-08 the keyless CoinGecko API returns
  HTTP 401 for onchain endpoints, so the skeleton cannot fetch onchain data
  keyless from `api.coingecko.com`. All numbers are still real onchain data —
  nothing is fabricated. See `docs/METHODOLOGY.md` — including the open
  skeleton-vs-megafilter comparison (the skeleton's 100% survival rates
  were survivorship bias; the megafilter measures 25.0% at 1d, 1.9% at 7d,
  7.8% at 30d).
- **Rate limits respected:** 200 ms between Pro requests (Analyst: 500/min),
  15 s between keyless requests, exponential backoff, `Retry-After`
  honoured. No runtime calls to CoinGecko from the browser — the dashboard
  reads committed JSON only.

## How Solana is used

- All data is Solana onchain data (`network = solana`): pools, tokens, DEXes,
  liquidity, volume and transactions. A token is tracked by its mint address;
  its oldest pool is its birth pool. Launchpad attribution follows the DEX of
  the birth pool (pump.fun, Raydium, Meteora, Orca, PumpSwap, …), with
  migration recorded, not double-counted.

## Methodology (short)

A token is **alive** when its oldest pool has `reserve_in_usd ≥ $1,000` AND
(`24h volume ≥ $100` OR `24h transactions ≥ 10`) AND a quoted price above
zero. **Dead** when any fails — including when the pool vanishes from the API.
Dead-pool rate = dead ÷ judged. Full definitions, thresholds, sensitivity
table and biases: `docs/METHODOLOGY.md` (also rendered on the dashboard).

## Collector

```sh
npm run collect            # intake (megafilter with key, else public) + refresh (100 pools) + aggregate + enrich (250) + candles (5 survivors)
npm run collect -- --skip-intake --refresh-limit=20 --enrich-limit=10 --skip-candles
npm run intake             # public intake only
npm run intake:megafilter  # megafilter intake only (requires the Analyst key)
npm run refresh -- --limit=20
npm run enrich -- --limit=10   # token metadata (categories, GT Score, authorities)
npm run candles            # 30d OHLCV for the 5 spotlight survivors
npm run aggregate          # snapshots -> data/aggregates.json (no network)
```

Data layout: `data/pools.json` (registry, one row per token),
`data/snapshots/YYYY-MM-DD.json` (one row per pool per day),
`data/aggregates.json` (what the build reads). Snapshots are committed to the
repo — they are the audit trail and the cache, so judges never need a key.

## Setup

```sh
npm install
cp .env.example .env   # optional; only when you have a CoinGecko Analyst key
npm run collect        # fetch real data (megafilter intake with a key, public intake without)
npm run dev            # or: npm run build && npm run preview
```

The Analyst key was claimed 2026-12-08 via the Tally access form (valid
until 31 Dec 2026). The key lives only in `.env` (gitignored) and in the
`COINGECKO_API_KEY` GitHub Secret for Actions. It never appears in the repo,
the build output, or the browser.

## Screenshots / demo

Demo video (≤3 min, script in `docs/DEMO-SCRIPT.md`): _link added at
submission time — recorded from the live dashboard, figures read from
screen only._

## Attribution

Data by [CoinGecko](https://www.coingecko.com/) (via the CoinGecko Pro API
megafilter; the 8 Dec skeleton used the GeckoTerminal public API). Survival
scores and labels are our computation, not CoinGecko fields.

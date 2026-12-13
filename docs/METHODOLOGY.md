# Methodology — Launchpad Survival Dashboard

## The question

Of all the tokens born on a Solana launchpad, how many still have real
liquidity after 7 and 30 days — and does it depend on which launchpad they
were born on?

## Definitions

### Alive / dead (operational)

A token is **ALIVE** at the moment of measurement when ALL three hold for
its oldest pool (its birth pool):

1. **Real liquidity:** `reserve_in_usd ≥ $1,000`.
2. **Real activity:** `volume_usd.h24 ≥ $100` **OR** `transactions.h24 ≥ 10`.
3. **Price still quoted:** `base_token_price_usd > 0` and the pool is still
   returned by the API.

It is **DEAD** when any condition fails. A pool that has vanished from the
API entirely counts as dead (vanishing *is* the death signal), not as
missing data.

**Dead-pool rate** = dead ÷ judged (judged = alive + dead; tokens not yet
old enough for a given age are `pending`, never counted as dead).

### Sensitivity

The headline uses a $1,000 reserve threshold. The dashboard also reports
the alive rate at $100 and $5,000, so readers can see how much the headline
depends on the threshold.

### Cohort

A **cohort** is all tokens whose `pool_created_at` falls in one calendar day
(UTC). Ages reported: **1d** (early death — most tokens die within 24 hours),
**7d** and **30d** (headline).

### Unit of analysis

The unit is the **token** (mint address), represented by its **oldest pool**.
One token can have many pools (pump.fun → migration to Raydium). Without
dedup, a migrating token would count twice and survival would look better
than it is. Migration is recorded (`migrated_to_dex`) but the token stays
attributed to its launchpad of origin.

### Launchpad attribution (deterministic, in this order)

1. DEX id of the token's oldest pool (`pump-fun` → pump.fun, `raydium` →
   Raydium, `meteora` → Meteora, `orca` → Orca, `pumpswap` → PumpSwap, …).
2. If the birth DEX is shared infra (e.g. Meteora DBC), the GeckoTerminal
   category IDs from token info decide.
3. Still unidentified → `Other / Unknown`. Never guessed.
4. Migration: born on pump.fun, later on Raydium = launchpad **pump.fun**,
   with a "migrated → Raydium" badge.

## Two measurement methods

| Method | How | Honest limit |
|---|---|---|
| **A. Cross-sectional** (headline from day 1) | Sample pools aged 7d (±12h) and 30d (±12h) *today* (via megafilter age filters when the key arrives) and check their status now. | Not purely longitudinal: market conditions at measurement ≠ conditions at birth; pools that already vanished from the index are not sampled (survivorship bias). |
| **B. Longitudinal / snapshot** (from 9 Dec) | The collector stores a daily snapshot (`reserve_in_usd`, `volume_usd.h24`, tx) for every tracked pool; the curve is computed from our own snapshots. | Needs time: the first full 7d cohort completes 16 Dec — after the deadline. The demo's longitudinal curve is partial (ages 0–7d) and the 30d line is cross-sectional. The UI says so. |

## Data sources

### Skeleton (8 Dec, before the key)

- **GeckoTerminal public API** (`api.geckoterminal.com/api/v2`) — CoinGecko's
  own onchain terminal, same pool data in the same JSON:API shape:
  `new_pools` + `trending_pools` (intake), pool detail (refresh), OHLCV
  (price candles), `dexes` (launchpad mapping), token info (metadata).
- **Why not `api.coingecko.com` keyless:** as of 2026-12-08 the keyless
  CoinGecko API returns HTTP 401 for onchain endpoints
  ("Requests without API key are not allowed for this endpoint"), verified
  live. The skeleton therefore cannot fetch onchain data keyless from
  `api.coingecko.com`.
- **Cohort bias of the skeleton:** cohorts are defined from `pool_created_at`
  of pools our own intake saw. The sample is smaller and biased toward pools
  that were still alive at intake. This is labelled on the dashboard
  ("Skeleton — public intake, temporary sample") and in `aggregates.json`.
  The bias is quantified below (§ "Skeleton vs megafilter").
- **Local filters** (megafilter does these server-side once the key arrives):
  `reserve_in_usd ≥ $10` (drops dust spam), price > 0, mint present.
  No GT Score filter is available without the key.

### Megafilter intake (since 8 Dec 2026 — Analyst key arrived)

- **CoinGecko Pro API** (`pro-api.coingecko.com/api/v3`, `x-cg-pro-api-key`):
  `/onchain/pools/megafilter` with `pool_created_hour_min/max` for true age
  cohorts, `reserve_in_usd_min=10`. Implemented in
  `scripts/intake-megafilter.ts`; `scripts/collect.ts` uses it automatically
  whenever `COINGECKO_API_KEY` is set, and falls back to the public intake
  without a key. Survival, aggregation and UI are unchanged — only the
  intake module knows the source.
- **Age windows** (±12h around the target age): 1d = 12–36h, 7d = 144–192h,
  30d = 696–744h.
- **Stratified sampling:** `sort=pool_created_at_desc` walks from the young
  edge of a window, so paging 1..N would only sample the youngest pools.
  Each 48h window is therefore split into 6h slices and the first 2 pages
  (20 pools/page) of every slice are fetched — 16 pages per cohort. The
  within-slice clustering bias is bounded to 6h. The sample is a sample,
  never a census: see § "Sampling".
- **Why no `checks=good_gt_score` on the main pass:** probed live 8 Dec —
  it returns 1d → 5 pools, 7d → 5 pools (2 distinct tokens), 30d → **0
  pools**. As the main intake filter it would leave the 30d cohort empty.
  It runs only as a **control pass** (1 page per slice) so its effect is
  measured: see the comparison below. The main pass keeps the light
  `reserve_in_usd_min=$10` dust filter (same as the skeleton's local
  filter, so the two intakes are comparable on this axis). A $1,000 floor
  at intake would pre-select survivors and make "dead" unobservable, so
  the $1,000 headline threshold is applied locally at evaluation time,
  never at intake.
- **Quote mints dropped:** a few rows have SOL or USDC as their base token
  (a SOL/USDC pool, not a launchpad token). They are excluded from the
  sample. The skeleton registry contained none.
- **Top holders / holders chart / wallet endpoints:** Analyst+ — available
  with the key since 8 Dec, but not yet wired into the collector. The
  "survival quality" section still uses reserve, volume, transactions and
  GT Score (when available).

## Skeleton vs megafilter — the comparison (8 Dec 2026)

The megafilter intake ran once on 2026-12-08 (~10:30 WIB) and its numbers
are compared openly with the skeleton's. They differ a lot — the difference
is the finding, not a bug to hide. Raw per-pass numbers live in
`data/megafilter-comparison.json`.

### Cohort survival rates

| Cohort | Skeleton (GeckoTerminal public intake) | Megafilter main pass (Pro, true age window) |
|---|---|---|
| Tokens tracked | 95 | 892 after merge (797 new; 800 distinct in the megafilter sample) |
| Alive now | 66.3% (63/95) | 16.6% (148/892) |
| Alive 1d | 100% (n=18) | **25.0%** at exactly 1d (n=80, 1d window only); dashboard rateAtAge(1d) = 9.7% (n=733, all tokens ≥1d old) |
| Alive 7d | 100% (n=13) | **1.9%** at exactly 7d (n=160, 7d window only); dashboard rateAtAge(7d) = 9.1% (n=486) |
| Alive 30d | 100% (n=11) | **7.8%** at exactly 30d (n=154, 30d window only); dashboard rateAtAge(30d) = 13.9% (n=165) |
| Dead-pool rate | 33.7% | 83.4% |
| Median death age | ~0 days | 7.3 days |

Why the dashboard rates (9.7% / 9.1% / 13.9%) differ from the window rates
(25.0% / 1.9% / 7.8%): the dashboard's `rateAtAge(T)` counts **every**
token aged ≥ T days — including the older cohorts, which are mostly dead —
while a window rate counts only the tokens born inside that window. Both
are correct for their own question; the window rates are the clean
per-cohort measurement, the dashboard rates are the registry-wide summary.

### What the comparison proves

1. **The skeleton's 100% rates were survivorship bias, as warned.** Its
   7d/30d samples (n=13/11) came from `trending_pools` — old pools that
   are still alive and trading by construction. Only survivors could be
   sampled at those ages. The megafilter's true age windows sample the
   birth cohort itself, and the real 7d survival is ~2%, not 100%.
2. **The 7d cohort is the graveyard.** 320 tokens born 6–8 days ago, only
   3 alive (0.9% alive now). Pump.fun dominates the sample (262 of 321)
   with 1 survivor. The 30d cohort does *better* (7.8% at 30d) — the curve
   is not monotonic, because these are **different birth cohorts measured
   on the same day**, not one cohort followed over time. Birth-week market
   conditions differ; the longitudinal curve (from our own daily snapshots)
   is what will eventually show one cohort's true path.
3. **Death is activity death, not liquidity drain.** Among the dead in the
   7d window (317 of 321), only 64 failed on reserve (< $1,000); **253 had
   reserve ≥ $1,000 but no trading** (24h volume < $100 and < 10 tx).
   Same in the 30d window: 33 liquidity failures vs 252 activity-only
   failures. Median reserve stays ~$1,500 in every cohort — pools do not
   drain to zero, they just stop trading. (No token failed on price alone.)
4. **Launchpads differ sharply.** After the merge: pump.fun 632 tokens,
   dead rate 86.7%, alive 7d 2.1%; PumpSwap 120 tokens, alive 7d 20.4%;
   Raydium 23 tokens, alive 7d 43.5%. That spread is the dashboard's core
   story, and it only appears with a real sample.

### The `good_gt_score` control pass

| Cohort | Control pass (checks=good_gt_score) | Main pass (no checks) |
|---|---|---|
| 1d | 5 tokens, 100% alive | 160 tokens, 31.3% alive now |
| 7d | 2 tokens, 100% alive | 320 tokens, 0.9% alive now |
| 30d | 0 tokens | 314 tokens, 8.6% alive now |

The filter keeps only the already-healthy tokens and returns nothing at
all for the 30d cohort. Used as an intake filter it would measure the
filter, not survival. That is why the main pass does not use it.

## Sampling

Solana births thousands of new pools per day; a full census is impossible
(megafilter returns 20 per page, deeper paging is expensive). The skeleton
intakes `new_pools` pages 1–2 + `trending_pools` page 1 per run (~60 pools
per run, deduped to distinct tokens). The megafilter intake stratifies each
48h cohort window into 6h slices and takes the first 2 pages of every
slice (16 pages, up to 320 pools per cohort). The collector runs 2×/day, so
the registry grows steadily. We report the sample size everywhere and never
claim "all Solana tokens".

## Collection schedule

GitHub Actions cron, 06:00 and 18:00 UTC: intake → refresh → aggregate →
commit `data/` → rebuild → deploy to GitHub Pages. The key lives in
`.env` locally (gitignored) and in the `COINGECKO_API_KEY` GitHub Secret
for Actions (set when the repo is created; the workflow already reads it).
With the key, each run uses the megafilter intake; without it, the public
intake. Pro runs wait 200 ms between requests (Analyst: 500/min) and
honour `Retry-After` with exponential backoff; keyless runs wait 15 s.

## What is NOT available

- **Liquidity history:** no API (any plan) returns past `reserve_in_usd`.
  OHLCV gives price only. That is why we snapshot it ourselves.
- **Top holders / holders chart / wallet endpoints:** Analyst+ only;
  available with the key since 8 Dec, but not yet wired into the collector.
  The "survival quality" section uses reserve, volume, transactions and
  GT Score (when available) until then.
- **Honeypot check:** `no_honeypot` is not supported on Solana; we use
  `checks=good_gt_score` as a control pass only (see the comparison above)
  + token info (`mint_authority`/`freeze_authority`) instead (key mode).

## Auditability

Every number on the dashboard traces to committed raw data:
`data/pools.json` (registry) and `data/snapshots/YYYY-MM-DD.json` (daily
rows). Recompute with `npm run aggregate` — it needs no network and no key.

## Risk signals (added 12 Dec 2026, patterns from research C4/C5)

Implemented in `src/lib/risk.ts`, offline-tested by `scripts/test-risk.ts`
(12/12 pass). Patterns only — no third-party code: the Strata MCP
competitor has no detected licence and its paid endpoint is never called;
the Solana hardening reference was an unmerged PR.

- **Authority snapshot-diff:** mint/freeze authority is compared between
  enrichment snapshots. Authority that *returns* after renounce
  (`freeze_returned` / `mint_returned`) is flagged as the highest-risk
  change. A token counts as compared only when enriched in both
  snapshots; otherwise it is **unknown**, never assumed unchanged.
  Coverage after the 12 Dec bulk enrich (1,000 token-info calls, 0
  failures, inside the Analyst quota): **1,004 of 6,030 tokens enriched
  (16.7%)**, including every still-unattributed token. Of the enriched
  set, 713 still have both mint and freeze authority set and 291 have
  both renounced (null). That is a biased batch — unattributed tokens
  are enriched first — not a population rate, so no authority headline
  is published on the dashboard yet. The collector now enriches
  250/run (2×/day), so the registry-wide baseline completes in about
  nine more days; the diff becomes meaningful once a second enriched
  snapshot exists for the same tokens.
- **Holder concentration:** aggregated per **owner**, not per token
  account, so splitting across accounts cannot hide concentration.
  Unobserved supply gets a conservative bound (assumed held by the
  largest owner). Missing supply/owner data fails closed to
  `unknown` with null scores. The top-holders endpoint is Analyst+
  and not yet wired into the collector, so this is a tested module
  awaiting its data leg — no holder number is published yet.

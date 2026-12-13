# Offline sample — verify without a key or network

Everything a judge needs is committed: `data/pools.json` (registry),
`data/snapshots/YYYY-MM-DD.json` (daily rows), `data/aggregates.json`
(headline numbers with endpoint+value+timestamp `citations`), and
`data/run-trace.json` (last collector run: steps, endpoints, outcome,
degradation notes, missing-data rules).

```sh
npm ci
npm test            # offline unit tests, no key
npm run aggregate   # recompute aggregates from committed snapshots, no network
npm run build       # static site from committed JSON, no key
```

Missing-data rules (also in `data/run-trace.json`): null fields are never
imputed; empty judged sets give `null` rates, not 0; a vanished pool counts
as dead; unenriched tokens are `unknown` for authority/holder signals.
On HTTP 401/403 the collector degrades to the public GeckoTerminal intake
and labels the run `degraded` — public data is never relabelled as Pro.

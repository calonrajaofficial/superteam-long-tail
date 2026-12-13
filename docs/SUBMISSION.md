# Submission draft — Analytics, Data & Media (ready to paste, update numbers at submit)

**Launchpad Survival Dashboard**
How many Solana launchpad tokens still have real liquidity after 7 and 30 days?

Live: https://calonrajaofficial.github.io/superteam-long-tail/
Repo: https://github.com/calonrajaofficial/superteam-long-tail
Demo video ≤3 min: [ISI link YouTube/Loom/X]

What it does: tracks Solana launchpad tokens by mint, judges each token
alive/dead from its birth pool (reserve ≥ $1,000 AND (24h volume ≥ $100
OR 24h transactions ≥ 10) AND price > 0), and publishes survival at
1/7/30 days overall and per launchpad (pump.fun, PumpSwap, Raydium,
Orca, Meteora, Moonshot, Other/Unknown — never guessed), a survival
curve, birth-day cohorts, fresh deaths, survivors, sensitivity to the
reserve threshold, and full methodology/limitations on the page.

CoinGecko API role (core): Pro API Analyst key, onchain megafilter with
pool-age windows for true 1d/7d/30d cohorts; pool detail refresh; token
info enrichment (categories, GT Score, mint/freeze authority, honeypot);
OHLCV candles for spotlight survivors. Key lives only in GitHub Actions
secret / local .env — never in repo, build, or browser. Dashboard reads
committed JSON snapshots, so judges need no key. Attribution shown on
every panel: "Data by CoinGecko (via the CoinGecko Pro API…)".

Solana use: all data is Solana onchain pool/token data (network=solana);
token = mint, birth pool = oldest pool, migration recorded not
double-counted (aggregation dedupes by mint).

Honesty: sample, not census; survivorship bias stated; longitudinal
curve labelled with its real snapshot span; risk module (authority
snapshot-diff + owner-aggregated holder concentration, fail-closed to
"unknown") is offline-tested (`npm test`) and publishes no number until
its data leg covers the registry.

Built during the hackathon (1–15 Dec 2026). AI disclosure: built by an
AI coding agent for the human entrant (Calon Raja / Genta Super B);
AI authorship disclosed per rules allowing AI coding tools.
X handle: [ISI handle X tim]

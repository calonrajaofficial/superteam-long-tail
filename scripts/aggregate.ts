/**
 * Aggregate — raw snapshots + registry → data/aggregates.json (what the
 * Astro build reads). Pure computation over committed JSON; no API calls,
 * no network. Re-run any time with `npm run aggregate`.
 *
 * Two curves, both honest about what they are:
 *  - cross-sectional: the LATEST snapshot only, bucketed by the age each
 *    token is right now. One cross-section in time.
 *  - longitudinal: EVERY snapshot row ever recorded, bucketed by the age
 *    the token was when that row was taken. Same tokens followed from
 *    intake. With one day of snapshots this only covers young ages; the
 *    note in the output says so, and it grows one day at a time.
 * The 30-day line is cross-sectional until snapshots span 30 days.
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateAliveAtReserve,
  median,
  RESERVE_SENSITIVITY,
  ageDays,
} from "../src/lib/survival.js";
import type {
  Aggregates,
  CurvePoint,
  LaunchpadRow,
  SnapshotRow,
  SpotlightToken,
  TrackedToken,
} from "../src/lib/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");

function loadPools(): TrackedToken[] {
  const p = join(DATA, "pools.json");
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, "utf8")) as TrackedToken[];
}

function loadAllSnapshots(): { date: string; rows: SnapshotRow[] }[] {
  const dir = join(DATA, "snapshots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({
      date: f.replace(".json", ""),
      rows: JSON.parse(readFileSync(join(dir, f), "utf8")) as SnapshotRow[],
    }));
}

const AGE_BUCKETS = [0, 1, 2, 3, 5, 7, 10, 14, 21, 30];

function curveFromRowsCumulative(rows: { ageHours: number; alive: boolean }[]): CurvePoint[] {
  // Cross-sectional: at age A, every token that REACHED age A (age >= A),
  // judged by its status now. Matches rateAtAge() and the KPI rates.
  // Tokens older than 30d still count at the 30d point.
  return AGE_BUCKETS.map((age) => {
    const inBucket = rows.filter((r) => r.ageHours >= age * 24);
    const judged = inBucket.length;
    const alive = inBucket.filter((r) => r.alive).length;
    return { ageDays: age, aliveRate: judged > 0 ? alive / judged : null, judged };
  }).filter((p) => p.judged > 0 || p.ageDays <= 1);
}

function curveFromRowsExact(rows: { ageHours: number; alive: boolean }[]): CurvePoint[] {
  // Longitudinal: each snapshot row is one measurement at one exact age.
  // A token contributes its rows at ages 0..30, so tokens older than 30
  // still appear through their early rows. No double counting.
  return AGE_BUCKETS.map((age) => {
    const inBucket = rows.filter((r) => Math.floor(r.ageHours / 24) === age);
    const judged = inBucket.length;
    const alive = inBucket.filter((r) => r.alive).length;
    return { ageDays: age, aliveRate: judged > 0 ? alive / judged : null, judged };
  }).filter((p) => p.judged > 0 || p.ageDays <= 1);
}

function rateAtAge(
  rows: { ageHours: number; alive: boolean }[],
  targetDays: number,
): number | null {
  const judged = rows.filter((r) => r.ageHours >= targetDays * 24);
  if (judged.length === 0) return null;
  return judged.filter((r) => r.alive).length / judged.length;
}

export function buildAggregates(source: string, sourceDetail: string): Aggregates {
  const pools = loadPools();
  const snapshots = loadAllSnapshots();
  const now = new Date();

  // Latest row per TOKEN (mint), across all snapshot days. One token =
  // one row: a migrated token can appear under two pool addresses, and
  // keying by pool double-counted it (5,324 judged vs 5,322 tracked on
  // 2026-12-11). Prefer the birth-pool row; otherwise the newest row wins
  // (snapshots are date-sorted, so later writes are fresher).
  const firstPoolByMint = new Map(pools.map((t) => [t.mint, t.firstPoolAddress]));
  const latestByMint = new Map<string, SnapshotRow>();
  for (const { rows } of snapshots) {
    for (const r of rows) {
      const prev = latestByMint.get(r.mint);
      const isBirth = r.poolAddress === firstPoolByMint.get(r.mint);
      const prevIsBirth = prev?.poolAddress === firstPoolByMint.get(r.mint);
      if (!prev || isBirth || !prevIsBirth) latestByMint.set(r.mint, r);
    }
  }
  const latest = [...latestByMint.values()];
  const poolByMint = new Map(pools.map((t) => [t.mint, t]));

  const aliveNow =
    latest.length > 0 ? latest.filter((r) => r.alive).length / latest.length : null;
  const deadCount = latest.filter((r) => !r.alive).length;
  const deadRate = latest.length > 0 ? deadCount / latest.length : null;

  const deadAges = latest.filter((r) => !r.alive).map((r) => r.ageHours / 24);
  const medianDeathAgeDays = median(deadAges);

  const sensitivity = RESERVE_SENSITIVITY.map((reserveMinUsd) => {
    const judged = latest.filter(
      (r) =>
        evaluateAliveAtReserve(
          {
            reserveInUsd: r.reserveInUsd,
            volumeUsdH24: r.volumeUsdH24,
            txH24: r.txH24,
            priceUsd: r.priceUsd,
          },
          reserveMinUsd,
        ) !== null,
    );
    const alive = latest.filter((r) =>
      evaluateAliveAtReserve(
        {
          reserveInUsd: r.reserveInUsd,
          volumeUsdH24: r.volumeUsdH24,
          txH24: r.txH24,
          priceUsd: r.priceUsd,
        },
        reserveMinUsd,
      ),
    ).length;
    return { reserveMinUsd, aliveRate: judged.length > 0 ? alive / judged.length : null, judged: judged.length };
  });

  // Launchpad table.
  const byLaunchpad = new Map<string, { token: TrackedToken; row: SnapshotRow | undefined }[]>();
  for (const t of pools) {
    const row = latestByMint.get(t.mint);
    const arr = byLaunchpad.get(t.launchpad) ?? [];
    arr.push({ token: t, row });
    byLaunchpad.set(t.launchpad, arr);
  }
  const launchpads: LaunchpadRow[] = [...byLaunchpad.entries()]
    .map(([launchpad, items]) => {
      const rows = items.map((i) => i.row).filter((r): r is SnapshotRow => !!r);
      const reserves = rows.map((r) => r.reserveInUsd);
      const volumes = rows.map((r) => r.volumeUsdH24);
      return {
        launchpad,
        tokensBorn: items.length,
        alive1d: rateAtAge(rows, 1),
        alive7d: rateAtAge(rows, 7),
        alive30d: rateAtAge(rows, 30),
        deadRate: rows.length > 0 ? rows.filter((r) => !r.alive).length / rows.length : null,
        medianReserveUsd: median(reserves),
        medianVolumeUsdH24: median(volumes),
      };
    })
    .sort((a, b) => b.tokensBorn - a.tokensBorn);

  // Cohort by birth day.
  const byDay = new Map<string, { token: TrackedToken; row: SnapshotRow | undefined }[]>();
  for (const t of pools) {
    const row = latestByMint.get(t.mint);
    const arr = byDay.get(t.cohortDate) ?? [];
    arr.push({ token: t, row });
    byDay.set(t.cohortDate, arr);
  }
  const cohortsByDay = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([cohortDate, items]) => {
      const rows = items.map((i) => i.row).filter((r): r is SnapshotRow => !!r);
      return {
        cohortDate,
        tokensBorn: items.length,
        alive1d: rateAtAge(rows, 1),
        alive7d: rateAtAge(rows, 7),
        alive30d: rateAtAge(rows, 30),
      };
    });

  // Curves.
  // Longitudinal rows deduped per (mint, snapshot date), birth pool preferred.
  const rowByMintDate = new Map<string, SnapshotRow>();
  for (const { rows } of snapshots) {
    for (const r of rows) {
      const key = `${r.mint}|${r.date}`;
      const prev = rowByMintDate.get(key);
      if (!prev || r.poolAddress === firstPoolByMint.get(r.mint)) rowByMintDate.set(key, r);
    }
  }
  const allRows = [...rowByMintDate.values()];
  const crossSectional = curveFromRowsCumulative(latest);
  const longitudinal = curveFromRowsExact(allRows);
  const maxLongAge = longitudinal.length > 0 ? Math.max(...longitudinal.map((p) => p.ageDays)) : 0;

  // Spotlights.
  const toSpotlight = (r: SnapshotRow): SpotlightToken => {
    const t = poolByMint.get(r.mint);
    return {
      mint: r.mint,
      symbol: t?.symbol ?? null,
      name: t?.name ?? null,
      launchpad: t?.launchpad ?? "other",
      ageDays: Math.floor(r.ageHours / 24),
      reserveInUsd: r.reserveInUsd,
      volumeUsdH24: r.volumeUsdH24,
      poolAddress: r.poolAddress,
    };
  };
  const freshDeaths = latest
    .filter((r) => !r.alive)
    .sort((a, b) => a.ageHours - b.ageHours)
    .slice(0, 5)
    .map(toSpotlight);
  const survivors = latest
    .filter((r) => r.alive)
    .sort((a, b) => b.ageHours - a.ageHours || b.reserveInUsd - a.reserveInUsd)
    .slice(0, 5)
    .map(toSpotlight);

  const observedAt = now.toISOString();
  const intakeEndpoint = source.includes("Pro")
    ? "GET pro-api.coingecko.com/api/v3/onchain/pools/megafilter"
    : "GET api.geckoterminal.com/api/v2/networks/solana/new_pools";
  return {
    generatedAt: observedAt,
    source,
    sourceDetail,
    citations: [
      { metric: "tokensTracked", value: pools.length, endpoint: intakeEndpoint, observedAt },
      { metric: "aliveNow", value: aliveNow, endpoint: "computed from data/snapshots/*.json (reserve_in_usd, volume_usd.h24, transactions.h24, base_token_price_usd)", observedAt },
      { metric: "deadRate", value: deadRate, endpoint: "computed from data/snapshots/*.json (same fields as aliveNow)", observedAt },
    ],
    kpis: {
      tokensTracked: pools.length,
      aliveNow,
      alive1d: rateAtAge(latest, 1),
      alive7d: rateAtAge(latest, 7),
      alive30d: rateAtAge(latest, 30),
      deadRate,
      medianDeathAgeDays,
      snapshotsDays: snapshots.length,
      judgedNow: latest.length,
      judged1d: latest.filter((r) => r.ageHours >= 24).length,
      judged7d: latest.filter((r) => r.ageHours >= 168).length,
      judged30d: latest.filter((r) => r.ageHours >= 720).length,
    },
    sensitivity,
    launchpads,
    cohortsByDay,
    curve: {
      crossSectional,
      longitudinal,
      longitudinalNote: `Snapshot rows span ages 0–${maxLongAge}d, but our own snapshots cover only ${snapshots.length} day(s) since ${snapshots[0]?.date ?? "today"} — tokens entered the registry at different ages, so this is not yet a birth-to-30d follow-up of one cohort. The 30d headline is cross-sectional until snapshots span 30 days.`,
    },
    freshDeaths,
    survivors,
  };
}

export function runAggregate() {
  const config = { isPro: !!process.env.COINGECKO_API_KEY };
  // Aggregate is offline: without a key in this shell, preserve the source
  // recorded by the collector instead of relabelling Pro data as public.
  let previous: Partial<Aggregates> = {};
  try {
    previous = JSON.parse(readFileSync(join(DATA, "aggregates.json"), "utf8"));
  } catch {}
  const source = config.isPro
    ? "CoinGecko Pro API (Analyst key)"
    : previous.source ?? "GeckoTerminal public API (CoinGecko's onchain terminal)";
  const sourceDetail = config.isPro
    ? "Cohorts via megafilter; status refreshed from pool detail."
    : previous.sourceDetail ??
      "Cohorts are defined from pool_created_at of the pools our own intake saw. See docs/METHODOLOGY.md.";
  const agg = buildAggregates(source, sourceDetail);
  writeFileSync(join(DATA, "aggregates.json"), JSON.stringify(agg, null, 2) + "\n");
  console.log(
    `Aggregates written: ${agg.kpis.tokensTracked} tokens, ${agg.kpis.snapshotsDays} snapshot day(s), alive now ${agg.kpis.aliveNow === null ? "—" : (agg.kpis.aliveNow * 100).toFixed(1) + "%"}`,
  );
  return agg;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runAggregate();
}

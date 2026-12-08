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

  // Latest row per pool (across all snapshot days).
  const latestByPool = new Map<string, SnapshotRow>();
  for (const { rows } of snapshots) {
    for (const r of rows) latestByPool.set(r.poolAddress, r);
  }
  const latest = [...latestByPool.values()];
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
    const row = latestByPool.get(t.firstPoolAddress);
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
    const row = latestByPool.get(t.firstPoolAddress);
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
  const allRows = snapshots.flatMap((s) => s.rows);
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

  return {
    generatedAt: now.toISOString(),
    source,
    sourceDetail,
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
      longitudinalNote:
        maxLongAge < 30
          ? `Longitudinal curve only covers ages 0–${maxLongAge}d so far — snapshots began ${snapshots[0]?.date ?? "today"}. The 30d line is cross-sectional until snapshots span 30 days.`
          : "Longitudinal curve covers the full 0–30d range from our own snapshots.",
    },
    freshDeaths,
    survivors,
  };
}

export function runAggregate() {
  const config = { isPro: !!process.env.COINGECKO_API_KEY };
  const source = config.isPro
    ? "CoinGecko Pro API (Analyst key)"
    : "GeckoTerminal public API (CoinGecko's onchain terminal)";
  const sourceDetail = config.isPro
    ? "Cohorts via megafilter; status refreshed from pool detail."
    : "Temporary public intake until the Analyst key arrives (claim before 2026-12-12 23:59 UTC). Cohorts are defined from pool_created_at of the pools our own intake saw — a smaller, survival-biased sample. See docs/METHODOLOGY.md.";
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

/**
 * Intake (megafilter mode) — CoinGecko Pro megafilter with TRUE age cohorts.
 *
 * This is the intake the prep doc §10.3 planned for the day the Analyst key
 * arrived. Only this file knows the source. Everything downstream (refresh,
 * aggregate, UI) reads data/pools.json + data/snapshots/ and never touches
 * the API — same contract as intake-public.ts.
 *
 * LIVE FINDINGS (probed 2026-12-08, before writing this module):
 *   1. The age window IS honoured: every pool returned falls inside
 *      pool_created_hour_min/max. Cohorts are real, not approximate.
 *   2. sort=pool_created_at_desc walks from the window's YOUNG edge, so
 *      paging 1..N only samples the youngest pools in the window. This
 *      module therefore STRATIFIES: each 48h cohort window is split into
 *      6h slices and the first pages of every slice are fetched, so the
 *      sample spreads across the whole window instead of clustering at
 *      one edge. (Slice width bounds the within-slice clustering to 6h.)
 *   3. checks=good_gt_score is (nearly) EMPTY for old cohorts: probed
 *      1d → 5 pools, 7d → 5 pools (2 distinct tokens), 30d → 0 pools.
 *      As the main intake filter it would return an empty 30d cohort.
 *      It therefore runs here only as a CONTROL pass (1 page per slice),
 *      so its effect is measured and reported, not silently baked in.
 *   4. Some rows have SOL (or USDC) as their base token — a SOL/USDC pool,
 *      not a launchpad token. Quote mints are dropped (the skeleton
 *      registry had none; see data/megafilter-comparison.json).
 *
 * Filters on the main pass (deliberately light, so the dead rate is
 * measurable — a reserve floor of $1,000 at intake would pre-select
 * survivors and make "dead" unobservable):
 *   - reserve_in_usd_min = $10 (dust filter, same as the skeleton's local
 *     filter, so the two intakes are comparable on this axis)
 *   - price > 0, mint present, mint is not SOL/USDC
 * Alive/dead is evaluated LOCALLY with the $1,000 headline threshold
 * (src/lib/survival.ts), never by the server filter.
 *
 * Dedup / merge: one token = one row, represented by its OLDEST pool
 * (first-seen pool_created_at). If a fetched pool is OLDER than the
 * registry's first pool for that token, it REPLACES the origin (launchpad
 * re-attributed) — the megafilter can surface a true birth pool the
 * public intake missed. Migration is recorded, not double-counted.
 * A snapshot row is written only for a token's (final) first pool.
 *
 * Output: data/megafilter-comparison.json — per-pass cohort stats plus the
 * skeleton baseline (read from data/aggregates.json before the run), so
 * the skeleton-vs-megafilter comparison is auditable, not anecdotal.
 *
 * Requires COINGECKO_API_KEY (Analyst). Throws without it.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getApiConfig,
  getMegafilter,
  getDexes,
  parsePool,
  type ParsedPool,
} from "./coingecko.js";
import { attributeLaunchpad } from "../src/lib/launchpad.js";
import { evaluateAlive, ageHours } from "../src/lib/survival.js";
import { cohortDate } from "../src/lib/format.js";
import type { TrackedToken, SnapshotRow } from "../src/lib/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");
const POOLS_FILE = join(DATA, "pools.json");
const DEXES_FILE = join(DATA, "dexes.json");
const COMPARISON_FILE = join(DATA, "megafilter-comparison.json");

export const RESERVE_FLOOR_USD = 10;

/** Quote mints: a pool whose "token" is SOL or USDC is not a launchpad token. */
export const QUOTE_MINTS = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
]);

export interface CohortDef {
  name: "1d" | "7d" | "30d";
  /** Target age in days (for the strict rate: only pools this old count). */
  targetDays: number;
  minHours: number;
  maxHours: number;
}

/** Age windows: ±12h around the target age (prep §1.1 / §2.3). */
export const COHORTS: CohortDef[] = [
  { name: "1d", targetDays: 1, minHours: 12, maxHours: 36 },
  { name: "7d", targetDays: 7, minHours: 144, maxHours: 192 },
  { name: "30d", targetDays: 30, minHours: 696, maxHours: 744 },
];

export const SLICE_HOURS = 6;
export const PAGES_PER_SLICE_MAIN = 2;
export const PAGES_PER_SLICE_CONTROL = 1;

export interface PassStats {
  cohort: string;
  targetDays: number;
  /** "main" = no checks filter; "control" = checks=good_gt_score. */
  pass: "main" | "control";
  slices: number;
  pagesFetched: number;
  rowsFetched: number;
  quoteRowsDropped: number;
  distinctTokens: number;
  /** Alive rate over ALL sampled tokens in the window. */
  aliveNow: number | null;
  aliveNowJudged: number;
  /** Alive rate over sampled tokens already at least targetDays old. */
  aliveAtTarget: number | null;
  aliveAtTargetJudged: number;
  ageHoursMin: number | null;
  ageHoursMax: number | null;
}

function loadPools(): TrackedToken[] {
  if (!existsSync(POOLS_FILE)) return [];
  return JSON.parse(readFileSync(POOLS_FILE, "utf8")) as TrackedToken[];
}

function savePools(pools: TrackedToken[]) {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(POOLS_FILE, JSON.stringify(pools, null, 2) + "\n");
}

function loadSnapshot(date: string): SnapshotRow[] {
  const p = join(DATA, "snapshots", `${date}.json`);
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, "utf8")) as SnapshotRow[];
}

function saveSnapshot(date: string, rows: SnapshotRow[]) {
  mkdirSync(join(DATA, "snapshots"), { recursive: true });
  writeFileSync(join(DATA, "snapshots", `${date}.json`), JSON.stringify(rows, null, 2) + "\n");
}

function isRealToken(p: ParsedPool): boolean {
  return (
    !!p.mint &&
    !QUOTE_MINTS.has(p.mint) &&
    p.baseTokenPriceUsd !== null &&
    p.baseTokenPriceUsd > 0 &&
    p.reserveInUsd !== null &&
    p.reserveInUsd >= RESERVE_FLOOR_USD
  );
}

function statsForPass(
  cohort: CohortDef,
  pass: "main" | "control",
  slices: number,
  pagesFetched: number,
  rows: ParsedPool[],
  quoteDropped: number,
  now: Date,
): PassStats {
  const byMint = new Map<string, ParsedPool>();
  for (const p of rows) {
    if (!isRealToken(p)) continue;
    const prev = byMint.get(p.mint!);
    if (!prev || new Date(p.poolCreatedAt) < new Date(prev.poolCreatedAt)) {
      byMint.set(p.mint!, p);
    }
  }
  const tokens = [...byMint.values()];
  const evals = tokens.map((p) => ({
    ageH: ageHours(p.poolCreatedAt, now),
    alive:
      evaluateAlive({
        reserveInUsd: p.reserveInUsd,
        volumeUsdH24: p.volumeUsdH24,
        txH24: p.txH24,
        priceUsd: p.baseTokenPriceUsd,
      }).status === "alive",
  }));
  const atTarget = evals.filter((e) => e.ageH >= cohort.targetDays * 24);
  const ages = evals.map((e) => e.ageH).filter((a) => Number.isFinite(a));
  return {
    cohort: cohort.name,
    targetDays: cohort.targetDays,
    pass,
    slices,
    pagesFetched,
    rowsFetched: rows.length,
    quoteRowsDropped: quoteDropped,
    distinctTokens: tokens.length,
    aliveNow:
      evals.length > 0 ? evals.filter((e) => e.alive).length / evals.length : null,
    aliveNowJudged: evals.length,
    aliveAtTarget:
      atTarget.length > 0 ? atTarget.filter((e) => e.alive).length / atTarget.length : null,
    aliveAtTargetJudged: atTarget.length,
    ageHoursMin: ages.length > 0 ? Math.min(...ages) : null,
    ageHoursMax: ages.length > 0 ? Math.max(...ages) : null,
  };
}

async function fetchCohortPass(
  cohort: CohortDef,
  checks: string | null,
  pagesPerSlice: number,
): Promise<{ rows: ParsedPool[]; quoteDropped: number; pagesFetched: number }> {
  const config = getApiConfig();
  const rows: ParsedPool[] = [];
  let quoteDropped = 0;
  let pagesFetched = 0;
  const slices = Math.round((cohort.maxHours - cohort.minHours) / SLICE_HOURS);
  for (let s = 0; s < slices; s++) {
    const minH = cohort.minHours + s * SLICE_HOURS;
    const maxH = minH + SLICE_HOURS;
    for (let page = 1; page <= pagesPerSlice; page++) {
      const res = await getMegafilter(
        { minHours: minH, maxHours: maxH, reserveMinUsd: RESERVE_FLOOR_USD, checks: checks ?? undefined, page },
        config,
      );
      pagesFetched++;
      if (res.data.length === 0) break; // empty page: slice exhausted
      for (const row of res.data) {
        const p = parsePool(row, res.included ?? []);
        if (p.mint && QUOTE_MINTS.has(p.mint)) {
          quoteDropped++;
          continue;
        }
        rows.push(p);
      }
      if (res.data.length < 20) break; // partial page: last page of this slice
    }
  }
  return { rows, quoteDropped, pagesFetched };
}

export async function runMegafilterIntake() {
  const config = getApiConfig();
  if (!config.isPro) {
    throw new Error("Megafilter intake requires COINGECKO_API_KEY (Analyst key).");
  }
  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  // Skeleton baseline (the aggregates.json on disk BEFORE this run) so the
  // comparison file carries both sides of the story.
  let skeletonBaseline: Record<string, unknown> | null = null;
  const aggPath = join(DATA, "aggregates.json");
  if (existsSync(aggPath)) {
    try {
      const agg = JSON.parse(readFileSync(aggPath, "utf8")) as {
        generatedAt: string;
        source: string;
        kpis: Record<string, unknown>;
      };
      skeletonBaseline = {
        generatedAt: agg.generatedAt,
        source: agg.source,
        kpis: agg.kpis,
      };
    } catch {
      skeletonBaseline = null;
    }
  }

  console.log(`Megafilter intake — Pro base ${config.baseUrl}, delay ${config.delayMs}ms`);
  console.log(`Slices: ${SLICE_HOURS}h, main ${PAGES_PER_SLICE_MAIN} pages/slice, control ${PAGES_PER_SLICE_CONTROL} page/slice`);

  const passStats: PassStats[] = [];
  const allFetched: ParsedPool[] = [];

  for (const cohort of COHORTS) {
    const main = await fetchCohortPass(cohort, null, PAGES_PER_SLICE_MAIN);
    passStats.push(statsForPass(cohort, "main", Math.round((cohort.maxHours - cohort.minHours) / SLICE_HOURS), main.pagesFetched, main.rows, main.quoteDropped, now));
    allFetched.push(...main.rows);
    console.log(
      `${cohort.name} main: ${main.rows.length} rows, ${main.pagesFetched} pages, ` +
        `${passStats[passStats.length - 1].distinctTokens} tokens, ` +
        `alive now ${passStats[passStats.length - 1].aliveNow === null ? "—" : (passStats[passStats.length - 1].aliveNow! * 100).toFixed(1) + "%"} ` +
        `(n=${passStats[passStats.length - 1].aliveNowJudged}), ` +
        `alive at ${cohort.targetDays}d ${passStats[passStats.length - 1].aliveAtTarget === null ? "—" : (passStats[passStats.length - 1].aliveAtTarget! * 100).toFixed(1) + "%"} ` +
        `(n=${passStats[passStats.length - 1].aliveAtTargetJudged})`,
    );

    const control = await fetchCohortPass(cohort, "good_gt_score", PAGES_PER_SLICE_CONTROL);
    passStats.push(statsForPass(cohort, "control", Math.round((cohort.maxHours - cohort.minHours) / SLICE_HOURS), control.pagesFetched, control.rows, control.quoteDropped, now));
    allFetched.push(...control.rows);
    console.log(
      `${cohort.name} control (good_gt_score): ${control.rows.length} rows, ${control.pagesFetched} pages, ` +
        `${passStats[passStats.length - 1].distinctTokens} tokens, ` +
        `alive now ${passStats[passStats.length - 1].aliveNow === null ? "—" : (passStats[passStats.length - 1].aliveNow! * 100).toFixed(1) + "%"}`,
    );
  }

  // Dex list (for the launchpad mapping note + data/dexes.json).
  try {
    const dexes = await getDexes(config);
    writeFileSync(
      DEXES_FILE,
      JSON.stringify(
        { fetchedAt: now.toISOString(), dexes: dexes.data.map((d) => ({ id: d.id, name: d.attributes.name })) },
        null,
        2,
      ) + "\n",
    );
    console.log(`dexes: ${dexes.data.length} recorded`);
  } catch (err) {
    console.warn("dexes fetch failed (non-fatal):", (err as Error).message);
  }

  // Dedupe the whole fetched set per token: oldest pool wins.
  const byMint = new Map<string, ParsedPool>();
  for (const p of allFetched) {
    if (!isRealToken(p)) continue;
    const prev = byMint.get(p.mint!);
    if (!prev || new Date(p.poolCreatedAt) < new Date(prev.poolCreatedAt)) {
      byMint.set(p.mint!, p);
    }
  }
  console.log(`${byMint.size} distinct tokens in the merged megafilter sample`);

  // Merge into the registry (same shape as intake-public.ts).
  const pools = loadPools();
  const byMintExisting = new Map(pools.map((t) => [t.mint, t]));
  let added = 0;
  let originReplaced = 0;
  const snapshotRows = loadSnapshot(today);
  const snapshotByPool = new Map(snapshotRows.map((r) => [r.poolAddress, r]));

  for (const p of byMint.values()) {
    const mint = p.mint!;
    const attr = attributeLaunchpad(p.dexId, p.dexId, []);
    const existing = byMintExisting.get(mint);
    if (!existing) {
      const status = evaluateAlive({
        reserveInUsd: p.reserveInUsd,
        volumeUsdH24: p.volumeUsdH24,
        txH24: p.txH24,
        priceUsd: p.baseTokenPriceUsd,
      });
      pools.push({
        mint,
        symbol: p.symbol === "N/A" ? null : p.symbol,
        name: p.tokenName === "N/A" ? null : p.tokenName,
        firstPoolAddress: p.poolAddress,
        firstPoolCreatedAt: p.poolCreatedAt,
        launchpad: attr.launchpad,
        launchpadConfidence: attr.confidence,
        migratedToDex: attr.migratedToDex,
        cohortDate: cohortDate(p.poolCreatedAt),
        status: status.status,
        firstSeenAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
      });
      added++;
    } else {
      existing.lastSeenAt = now.toISOString();
      // True birth pool surfaced later: the fetched pool is OLDER than the
      // registry's first pool, so it becomes the origin (re-attributed).
      if (new Date(p.poolCreatedAt) < new Date(existing.firstPoolCreatedAt)) {
        existing.firstPoolAddress = p.poolAddress;
        existing.firstPoolCreatedAt = p.poolCreatedAt;
        existing.launchpad = attr.launchpad;
        existing.launchpadConfidence = attr.confidence;
        existing.cohortDate = cohortDate(p.poolCreatedAt);
        originReplaced++;
      } else if (p.dexId && p.dexId !== existing.launchpad && !existing.migratedToDex) {
        existing.migratedToDex = p.dexId;
      }
    }

    // Snapshot row only for the token's (final) first pool.
    const firstPoolAddress = byMintExisting.get(mint)?.firstPoolAddress ?? p.poolAddress;
    if (p.poolAddress === firstPoolAddress && !snapshotByPool.has(p.poolAddress)) {
      const ev = evaluateAlive({
        reserveInUsd: p.reserveInUsd,
        volumeUsdH24: p.volumeUsdH24,
        txH24: p.txH24,
        priceUsd: p.baseTokenPriceUsd,
      });
      snapshotRows.push({
        date: today,
        poolAddress: p.poolAddress,
        mint,
        ageHours: Math.max(0, ageHours(p.poolCreatedAt, now)),
        reserveInUsd: p.reserveInUsd ?? 0,
        volumeUsdH24: p.volumeUsdH24 ?? 0,
        txH24: p.txH24 ?? 0,
        priceUsd: p.baseTokenPriceUsd ?? 0,
        alive: ev.status === "alive",
      });
    }
  }

  savePools(pools);
  saveSnapshot(today, snapshotRows);
  console.log(`Registry: ${pools.length} tokens (${added} new, ${originReplaced} origins replaced). Snapshot ${today}: ${snapshotRows.length} rows.`);

  const comparison = {
    generatedAt: now.toISOString(),
    method: {
      cohorts: COHORTS,
      sliceHours: SLICE_HOURS,
      pagesPerSliceMain: PAGES_PER_SLICE_MAIN,
      pagesPerSliceControl: PAGES_PER_SLICE_CONTROL,
      reserveFloorUsd: RESERVE_FLOOR_USD,
      mainPassFilter: "reserve_in_usd_min=10, no checks (checks=good_gt_score returns ~0 pools for old cohorts — see control pass)",
      controlPassFilter: "reserve_in_usd_min=10, checks=good_gt_score",
      note: "Alive/dead evaluated locally with the $1,000 headline threshold (src/lib/survival.ts). Sort is pool_created_at_desc within each 6h slice, so each slice's pages are its youngest pools — the slice width bounds that bias to 6h.",
    },
    skeletonBaseline,
    passes: passStats,
    merge: {
      distinctTokensFetched: byMint.size,
      added,
      originReplaced,
      registryTotal: pools.length,
      snapshotRowsToday: snapshotRows.length,
    },
  };
  writeFileSync(COMPARISON_FILE, JSON.stringify(comparison, null, 2) + "\n");
  console.log(`Comparison written to ${COMPARISON_FILE}`);
  return comparison;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMegafilterIntake().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

/**
 * Intake (public mode) — new pools via the public endpoint + LOCAL filters.
 *
 * Replaced by intake-megafilter.ts when the Analyst key arrives. Only this
 * file knows the source. Everything downstream (refresh, aggregate, UI)
 * reads data/pools.json + data/snapshots/ and never touches the API.
 *
 * Sources (public, no key):
 *   - new_pools pages 1-2 (newest Solana pools, 20/page)
 *   - trending_pools page 1 (adds older pools for age diversity)
 *
 * Local filters (megafilter has these server-side; we do them here):
 *   - reserve_in_usd >= $10 (drop dust spam, keep near-dead pools)
 *   - price > 0, mint present
 * Dedup: one token = one row, represented by its OLDEST pool (first-seen
 * pool_created_at). Migration is recorded, not double-counted.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getApiConfig,
  getNewPools,
  getTrendingPools,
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

export const RESERVE_FLOOR_USD = 10;

function loadPools(): TrackedToken[] {
  if (!existsSync(POOLS_FILE)) return [];
  return JSON.parse(readFileSync(POOLS_FILE, "utf8")) as TrackedToken[];
}

function savePools(pools: TrackedToken[]) {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(POOLS_FILE, JSON.stringify(pools, null, 2) + "\n");
}

function snapshotPath(date: string): string {
  return join(DATA, "snapshots", `${date}.json`);
}

function loadSnapshot(date: string): SnapshotRow[] {
  const p = snapshotPath(date);
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, "utf8")) as SnapshotRow[];
}

function saveSnapshot(date: string, rows: SnapshotRow[]) {
  mkdirSync(join(DATA, "snapshots"), { recursive: true });
  writeFileSync(snapshotPath(date), JSON.stringify(rows, null, 2) + "\n");
}

export async function runIntake(opts: { pages?: number; includeTrending?: boolean } = {}) {
  const config = getApiConfig();
  const pages = opts.pages ?? 2;
  const includeTrending = opts.includeTrending ?? true;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  console.log(`Intake — mode: ${config.isPro ? "CoinGecko Pro" : "public (GeckoTerminal)"}, base ${config.baseUrl}`);
  console.log(`Delay between requests: ${config.delayMs}ms`);

  const fetched: ParsedPool[] = [];

  for (let page = 1; page <= pages; page++) {
    const res = await getNewPools(page, config);
    for (const row of res.data) fetched.push(parsePool(row, res.included ?? []));
    console.log(`new_pools page ${page}: ${res.data.length} pools`);
  }
  if (includeTrending) {
    const res = await getTrendingPools(1, config);
    for (const row of res.data) fetched.push(parsePool(row, res.included ?? []));
    console.log(`trending_pools page 1: ${res.data.length} pools`);
  }

  // Local quality filter (megafilter does this server-side when the key arrives).
  const kept = fetched.filter(
    (p) =>
      p.mint &&
      p.baseTokenPriceUsd !== null &&
      p.baseTokenPriceUsd > 0 &&
      p.reserveInUsd !== null &&
      p.reserveInUsd >= RESERVE_FLOOR_USD,
  );
  console.log(`Fetched ${fetched.length} pools, kept ${kept.length} after local filter (reserve >= $${RESERVE_FLOOR_USD})`);

  // Dedupe per token: oldest pool wins (first-seen birth pool).
  const byMint = new Map<string, ParsedPool>();
  for (const p of kept) {
    const prev = byMint.get(p.mint!);
    if (!prev || new Date(p.poolCreatedAt) < new Date(prev.poolCreatedAt)) {
      byMint.set(p.mint!, p);
    }
  }
  console.log(`${byMint.size} distinct tokens after dedupe`);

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

  // Merge into the registry.
  const pools = loadPools();
  const byMintExisting = new Map(pools.map((t) => [t.mint, t]));
  let added = 0;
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
      // A newer pool on another DEX = migration signal (origin stays).
      if (p.dexId && p.dexId !== existing.launchpad && !existing.migratedToDex) {
        existing.migratedToDex = p.dexId;
      }
    }

    // Today's snapshot row from the intake state itself (it IS current).
    if (!snapshotByPool.has(p.poolAddress)) {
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
  console.log(`Registry: ${pools.length} tokens (${added} new). Snapshot ${today}: ${snapshotRows.length} rows.`);
  return { added, total: pools.length, snapshotRows: snapshotRows.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runIntake().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

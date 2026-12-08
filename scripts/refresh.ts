/**
 * Refresh — re-check the status of tracked pools from the pool detail
 * endpoint and append today's snapshot rows.
 *
 * Source-agnostic: it only reads data/pools.json and writes
 * data/snapshots/. A pool that 404s (vanished from the API) is recorded
 * as dead, not silently dropped — vanishing IS the death signal.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getApiConfig, getPool, parsePool } from "./coingecko.js";
import { evaluateAlive, ageHours } from "../src/lib/survival.js";
import type { TrackedToken, SnapshotRow } from "../src/lib/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");

function loadPools(): TrackedToken[] {
  const p = join(DATA, "pools.json");
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, "utf8")) as TrackedToken[];
}

function savePools(pools: TrackedToken[]) {
  writeFileSync(join(DATA, "pools.json"), JSON.stringify(pools, null, 2) + "\n");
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

export async function runRefresh(opts: { limit?: number } = {}) {
  const config = getApiConfig();
  const limit = opts.limit ?? 20;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  const pools = loadPools();
  if (pools.length === 0) {
    console.log("Refresh: registry empty, nothing to refresh. Run intake first.");
    return { refreshed: 0, dead: 0 };
  }

  // Refresh the stalest first (oldest lastSeenAt).
  const queue = [...pools]
    .sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt))
    .slice(0, limit);

  const snapshotRows = loadSnapshot(today);
  const seen = new Set(snapshotRows.map((r) => r.poolAddress));
  let refreshed = 0;
  let dead = 0;

  for (const token of queue) {
    try {
      const res = await getPool(token.firstPoolAddress, config);
      const p = parsePool(res.data, res.included ?? []);
      const ev = evaluateAlive({
        reserveInUsd: p.reserveInUsd,
        volumeUsdH24: p.volumeUsdH24,
        txH24: p.txH24,
        priceUsd: p.baseTokenPriceUsd,
      });
      if (!seen.has(p.poolAddress)) {
        snapshotRows.push({
          date: today,
          poolAddress: p.poolAddress,
          mint: token.mint,
          ageHours: Math.max(0, ageHours(token.firstPoolCreatedAt, now)),
          reserveInUsd: p.reserveInUsd ?? 0,
          volumeUsdH24: p.volumeUsdH24 ?? 0,
          txH24: p.txH24 ?? 0,
          priceUsd: p.baseTokenPriceUsd ?? 0,
          alive: ev.status === "alive",
        });
        seen.add(p.poolAddress);
      }
      token.status = ev.status;
      token.lastSeenAt = now.toISOString();
      if (ev.status === "dead") dead++;
      refreshed++;
      console.log(`refresh ${token.mint.slice(0, 8)}… ${ev.status} (reserve $${p.reserveInUsd ?? 0})`);
    } catch (err) {
      const msg = (err as Error).message;
      if (/HTTP 404/.test(msg)) {
        // Vanished from the API = dead. Record it, don't drop it.
        if (!seen.has(token.firstPoolAddress)) {
          snapshotRows.push({
            date: today,
            poolAddress: token.firstPoolAddress,
            mint: token.mint,
            ageHours: Math.max(0, ageHours(token.firstPoolCreatedAt, now)),
            reserveInUsd: 0,
            volumeUsdH24: 0,
            txH24: 0,
            priceUsd: 0,
            alive: false,
          });
          seen.add(token.firstPoolAddress);
        }
        token.status = "dead";
        token.lastSeenAt = now.toISOString();
        dead++;
        refreshed++;
        console.log(`refresh ${token.mint.slice(0, 8)}… dead (404, vanished from API)`);
      } else {
        console.warn(`refresh ${token.mint.slice(0, 8)}… failed: ${msg}`);
      }
    }
  }

  savePools(pools);
  saveSnapshot(today, snapshotRows);
  console.log(`Refresh done: ${refreshed} pools, ${dead} dead. Snapshot ${today}: ${snapshotRows.length} rows.`);
  return { refreshed, dead };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const limitArg = process.argv.find((a) => a.startsWith("--limit="));
  runRefresh({ limit: limitArg ? Number(limitArg.split("=")[1]) : undefined }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

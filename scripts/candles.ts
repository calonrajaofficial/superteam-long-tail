/**
 * Candles — 30-day daily OHLCV (price only) for the spotlight survivors.
 *
 * Reads data/aggregates.json, takes the 5 survivors, fetches each token's
 * birth-pool OHLCV and writes data/candles/<mint>.json. Token detail pages
 * render a price chart from these files when present.
 * Price only — never liquidity history (no API offers that).
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getApiConfig, getPoolOhlcv } from "./coingecko.js";
import type { Aggregates } from "../src/lib/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");

export interface CandleFile {
  mint: string;
  poolAddress: string;
  fetchedAt: string;
  /** [unix_ts, open, high, low, close, volume_usd] */
  candles: [number, number, number, number, number, number][];
}

export async function runCandles() {
  const config = getApiConfig();
  const aggPath = join(DATA, "aggregates.json");
  if (!existsSync(aggPath)) {
    console.log("Candles: no aggregates yet, run aggregate first.");
    return { fetched: 0 };
  }
  const agg = JSON.parse(readFileSync(aggPath, "utf8")) as Aggregates;
  const targets = agg.survivors.slice(0, 5);
  mkdirSync(join(DATA, "candles"), { recursive: true });

  let fetched = 0;
  for (const t of targets) {
    try {
      const res = await getPoolOhlcv(t.poolAddress, 30, config);
      const file: CandleFile = {
        mint: t.mint,
        poolAddress: t.poolAddress,
        fetchedAt: new Date().toISOString(),
        candles: res.data.attributes.ohlcv_list,
      };
      writeFileSync(join(DATA, "candles", `${t.mint}.json`), JSON.stringify(file, null, 2) + "\n");
      fetched++;
      console.log(`candles ${t.mint.slice(0, 8)}… ${file.candles.length} daily candles`);
    } catch (err) {
      console.warn(`candles ${t.mint.slice(0, 8)}… failed: ${(err as Error).message}`);
    }
  }
  console.log(`Candles done: ${fetched} tokens.`);
  return { fetched };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCandles().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

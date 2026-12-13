/**
 * Collector orchestrator — `npm run collect`.
 *   1. Intake new pools: megafilter age cohorts when the Analyst key is
 *      present (scripts/intake-megafilter.ts), else the public endpoint +
 *      local filter (scripts/intake-public.ts)
 *   2. Refresh a sample of tracked pools (validates refresh.ts)
 *   3. Aggregate snapshots → data/aggregates.json
 *   4. Enrich a sample of tokens with metadata (token info)
 *   5. Candles (30d OHLCV) for the spotlight survivors
 *
 * Flags: --skip-intake --refresh-limit=N --pages=N --enrich-limit=N --skip-candles
 * (--pages only affects the public intake; the megafilter intake uses its
 * own fixed 6h-slice stratification.)
 * Safe to run repeatedly; everything is idempotent (registry + snapshots
 * are merged, never overwritten blindly).
 */

import { runIntake } from "./intake-public.js";
import { runMegafilterIntake } from "./intake-megafilter.js";
import { runRefresh } from "./refresh.js";
import { runAggregate } from "./aggregate.js";
import { runEnrich } from "./enrich.js";
import { runCandles } from "./candles.js";
import { RunTrace, isAuthError } from "./trace.js";

const args = process.argv.slice(2);
const skipIntake = args.includes("--skip-intake");
const skipCandles = args.includes("--skip-candles");
const refreshLimitArg = args.find((a) => a.startsWith("--refresh-limit="));
const pagesArg = args.find((a) => a.startsWith("--pages="));
const enrichLimitArg = args.find((a) => a.startsWith("--enrich-limit="));

async function main() {
  const trace = new RunTrace();
  if (!skipIntake) {
    if (process.env.COINGECKO_API_KEY) {
      try {
        await trace.step("intake-megafilter", "GET /api/v3/onchain/pools/megafilter", () => runMegafilterIntake());
      } catch (err) {
        if (!isAuthError(err)) throw err;
        // Honest degradation: key rejected (401/403) -> public intake,
        // labelled degraded in the trace; never relabelled as Pro data.
        trace.note("intake-megafilter", "GET /api/v3/onchain/pools/megafilter", "degraded",
          `Pro intake rejected (${err instanceof Error ? err.message.slice(0, 200) : err}); falling back to public intake.`);
        await trace.step("intake-public-fallback", "GET /api/v2/networks/solana/new_pools",
          () => runIntake({ pages: pagesArg ? Number(pagesArg.split("=")[1]) : 2 }));
      }
    } else {
      await trace.step("intake-public", "GET /api/v2/networks/solana/new_pools",
        () => runIntake({ pages: pagesArg ? Number(pagesArg.split("=")[1]) : 2 }));
    }
  } else {
    trace.note("intake", null, "skipped", "--skip-intake");
    console.log("Intake skipped (--skip-intake).");
  }
  await trace.step("refresh", "GET pool detail", () => runRefresh({
    limit: refreshLimitArg ? Number(refreshLimitArg.split("=")[1]) : 100,
  }));
  await trace.step("aggregate", "offline: data/snapshots -> data/aggregates.json", () => runAggregate());
  await trace.step("enrich", "GET token info", () => runEnrich({
    limit: enrichLimitArg ? Number(enrichLimitArg.split("=")[1]) : 250,
  }));
  if (!skipCandles) {
    await trace.step("candles", "GET OHLCV", () => runCandles());
  } else {
    trace.note("candles", null, "skipped", "--skip-candles");
    console.log("Candles skipped (--skip-candles).");
  }
  trace.write("ok");
  console.log("Collect done. Trace: data/run-trace.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

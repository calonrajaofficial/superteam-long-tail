/**
 * Enrich — token metadata for tracked tokens (token info endpoint).
 *
 * Fetches, per token: categories + gt_category_ids (launchpad attribution
 * fallback), gt_score, mint/freeze authority, is_honeypot. Re-runs the
 * attribution when the launchpad is still "other"/unknown and the
 * categories now identify it.
 *
 * Polite: --limit tokens per run (default 10), stalest-first, preferring
 * tokens that were never enriched or are still unattributed. This is the
 * "metadata token" leg of the public intake.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getApiConfig, getTokenInfo } from "./coingecko.js";
import { attributeLaunchpad } from "../src/lib/launchpad.js";
import type { TrackedToken } from "../src/lib/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");

function loadPools(): TrackedToken[] {
  const p = join(DATA, "pools.json");
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, "utf8")) as TrackedToken[];
}

export async function runEnrich(opts: { limit?: number } = {}) {
  const config = getApiConfig();
  const limit = opts.limit ?? 10;
  const pools = loadPools();
  if (pools.length === 0) {
    console.log("Enrich: registry empty, nothing to enrich. Run intake first.");
    return { enriched: 0 };
  }

  // Prefer unattributed tokens, then never-enriched, then stalest.
  const queue = [...pools]
    .sort((a, b) => {
      const score = (t: TrackedToken) =>
        (t.launchpad === "other" ? 0 : 1) * 100 +
        (t.enrichedAt ? 1 : 0) * 10 +
        (t.enrichedAt ? new Date(t.enrichedAt).getTime() / 1e12 : 0);
      return score(a) - score(b);
    })
    .slice(0, limit);

  let enriched = 0;
  for (const token of queue) {
    try {
      const res = await getTokenInfo(token.mint, config);
      const a = res.data.attributes;
      token.categories = a.categories ?? [];
      token.gtCategoryIds = a.gt_category_ids ?? [];
      token.gtScore = a.gt_score ?? null;
      token.mintAuthority = (a as { mint_authority?: string }).mint_authority ?? null;
      token.freezeAuthority = (a as { freeze_authority?: string }).freeze_authority ?? null;
      token.isHoneypot = (a as { is_honeypot?: string }).is_honeypot ?? null;
      token.enrichedAt = new Date().toISOString();
      if (token.launchpad === "other" || token.launchpadConfidence === "unknown") {
        const attr = attributeLaunchpad(null, null, [
          ...(token.gtCategoryIds ?? []),
          ...(token.categories ?? []),
        ]);
        if (attr.launchpad !== "other") {
          token.launchpad = attr.launchpad;
          token.launchpadConfidence = attr.confidence;
        }
      }
      enriched++;
      console.log(
        `enrich ${token.mint.slice(0, 8)}… ${token.launchpad} (gt_score ${token.gtScore ?? "—"}, categories ${(token.categories ?? []).join(", ") || "—"})`,
      );
    } catch (err) {
      console.warn(`enrich ${token.mint.slice(0, 8)}… failed: ${(err as Error).message}`);
    }
  }

  writeFileSync(join(DATA, "pools.json"), JSON.stringify(pools, null, 2) + "\n");
  console.log(`Enrich done: ${enriched} tokens.`);
  return { enriched };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const limitArg = process.argv.find((a) => a.startsWith("--limit="));
  runEnrich({ limit: limitArg ? Number(limitArg.split("=")[1]) : undefined }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

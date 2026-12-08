/**
 * Launchpad attribution — deterministic rules (prep doc §3.3).
 *
 * Priority order:
 *   1. The DEX id of the token's OLDEST pool (its birth pool).
 *   2. If that DEX is a shared / generic AMM (e.g. Meteora DBC), the
 *      GeckoTerminal category IDs from token info decide.
 *   3. Still unidentified: "Other / Unknown" — never guessed.
 *   4. Migration: a token born on pump.fun that later migrated to Raydium
 *      is attributed to pump.fun (origin), with a "migrated → Raydium" badge.
 *
 * This module knows NOTHING about where the data came from.
 */

export type LaunchpadId =
  | "pump.fun"
  | "raydium"
  | "meteora"
  | "orca"
  | "pumpswap"
  | "jupiter"
  | "boop.fun"
  | "daos.fun"
  | "moonshot"
  | "other";

/** Canonical display names. */
export const LAUNCHPAD_NAMES: Record<LaunchpadId, string> = {
  "pump.fun": "pump.fun",
  raydium: "Raydium",
  meteora: "Meteora",
  orca: "Orca",
  pumpswap: "PumpSwap",
  jupiter: "Jupiter",
  "boop.fun": "Boop.fun",
  "daos.fun": "Daos.fun",
  moonshot: "Moonshot",
  other: "Other / Unknown",
};

/**
 * DEX ids as returned by the API, mapped to a launchpad.
 * "shared" means the DEX is shared infra (bonding-curve / DBC style) and
 * needs the token category to attribute the origin.
 */
const DEX_MAP: Record<string, LaunchpadId | "shared"> = {
  "pump-fun": "pump.fun",
  pumpfun: "pump.fun",
  "pump.fun": "pump.fun",
  raydium: "raydium",
  "raydium-clmm": "raydium",
  meteora: "meteora",
  "meteora-dbc": "shared",
  "meteora-dlmm": "meteora",
  orca: "orca",
  pumpswap: "pumpswap",
  jupiter: "jupiter",
  "boop-fun": "boop.fun",
  boopfun: "boop.fun",
  "daos-fun": "daos.fun",
  daosfun: "daos.fun",
  moonshot: "moonshot",
  "moonshot-dex": "moonshot",
};

/** Category ids (from token info) that identify a launchpad origin. */
const CATEGORY_MAP: Record<string, LaunchpadId> = {
  "pump-fun": "pump.fun",
  pumpfun: "pump.fun",
  raydium: "raydium",
  meteora: "meteora",
  orca: "orca",
  pumpswap: "pumpswap",
  "boop-fun": "boop.fun",
  "daos-fun": "daos.fun",
  moonshot: "moonshot",
};

export type AttributionConfidence = "dex" | "category" | "unknown";

export interface Attribution {
  launchpad: LaunchpadId;
  confidence: AttributionConfidence;
  /** DEX the token migrated to after birth, if any (origin still counts). */
  migratedToDex: string | null;
}

/**
 * Attribute a token to its launchpad of origin.
 *
 * @param firstDexId  DEX id of the token's oldest pool (birth pool).
 * @param latestDexId DEX id of the token's newest pool (migration detector).
 * @param categoryIds GeckoTerminal category IDs from token info (optional).
 */
export function attributeLaunchpad(
  firstDexId: string | null,
  latestDexId: string | null = null,
  categoryIds: string[] = [],
): Attribution {
  const first = (firstDexId ?? "").toLowerCase();
  const latest = (latestDexId ?? "").toLowerCase();

  let launchpad: LaunchpadId = "other";
  let confidence: AttributionConfidence = "unknown";

  const mapped = DEX_MAP[first];
  if (mapped && mapped !== "shared") {
    launchpad = mapped;
    confidence = "dex";
  } else {
    // Shared infra or unknown DEX: try the token categories.
    for (const cat of categoryIds) {
      const hit = CATEGORY_MAP[cat.toLowerCase()];
      if (hit) {
        launchpad = hit;
        confidence = "category";
        break;
      }
    }
  }

  // Migration: birth DEX differs from the latest DEX.
  const migratedToDex =
    latest && first && latest !== first ? latest : null;

  return { launchpad, confidence, migratedToDex };
}

/** Human label for a DEX id (falls back to the raw id). */
export function dexDisplayName(dexId: string): string {
  const mapped = DEX_MAP[dexId.toLowerCase()];
  if (mapped && mapped !== "shared") return LAUNCHPAD_NAMES[mapped];
  return dexId;
}

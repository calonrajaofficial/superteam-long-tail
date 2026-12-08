/**
 * Survival logic — the single source of truth for "alive / dead".
 *
 * A pool/token is ALIVE at age T (T = 1, 7 or 30 days) when ALL three hold
 * at the moment of measurement:
 *   1. Real liquidity: reserve_in_usd >= RESERVE_MIN_USD ($1,000)
 *   2. Real activity: volume_usd.h24 >= VOLUME_MIN_USD ($100) OR tx_h24 >= TX_MIN (10)
 *   3. Price still quoted: base_token_price_usd > 0 and the pool is still
 *      returned by the API (a pool that vanished from the API = dead).
 *
 * A pool is DEAD when any condition fails. Dead-pool rate = dead / cohort total.
 *
 * This module knows NOTHING about where the data came from (CoinGecko Pro
 * megafilter, GeckoTerminal public intake, or a committed snapshot). Only
 * the intake modules know the source. See docs/METHODOLOGY.md.
 */

export const RESERVE_MIN_USD = 1000;
export const VOLUME_MIN_USD = 100;
export const TX_MIN = 10;

// Sensitivity thresholds reported alongside the headline numbers.
export const RESERVE_SENSITIVITY = [100, 1000, 5000] as const;

export type AliveStatus = "alive" | "dead" | "pending";

export interface PoolStatusInput {
  reserveInUsd: number | null;
  volumeUsdH24: number | null;
  txH24: number | null;
  priceUsd: number | null;
  /** false when the pool no longer appears in the API at all. */
  presentInApi?: boolean;
}

export interface AliveEvaluation {
  status: AliveStatus;
  /** Which headline checks passed. */
  checks: { liquidity: boolean; activity: boolean; quoted: boolean };
  /** Human-readable reason when dead. */
  reason: string | null;
}

/** Headline alive/dead test at the $1,000 reserve threshold. */
export function evaluateAlive(input: PoolStatusInput): AliveEvaluation {
  const present = input.presentInApi !== false;
  const reserve = input.reserveInUsd ?? 0;
  const volume = input.volumeUsdH24 ?? 0;
  const tx = input.txH24 ?? 0;
  const price = input.priceUsd ?? 0;

  const liquidity = present && reserve >= RESERVE_MIN_USD;
  const activity = present && (volume >= VOLUME_MIN_USD || tx >= TX_MIN);
  const quoted = present && price > 0;

  if (!present) {
    return {
      status: "dead",
      checks: { liquidity: false, activity: false, quoted: false },
      reason: "pool no longer returned by the API",
    };
  }
  if (!liquidity) {
    return {
      status: "dead",
      checks: { liquidity, activity, quoted },
      reason: `reserve $${reserve.toLocaleString("en-US", { maximumFractionDigits: 0 })} < $${RESERVE_MIN_USD.toLocaleString("en-US")}`,
    };
  }
  if (!activity) {
    return {
      status: "dead",
      checks: { liquidity, activity, quoted },
      reason: `no real activity (24h volume $${volume.toLocaleString("en-US", { maximumFractionDigits: 0 })} < $${VOLUME_MIN_USD}, 24h tx ${tx} < ${TX_MIN})`,
    };
  }
  if (!quoted) {
    return {
      status: "dead",
      checks: { liquidity, activity, quoted },
      reason: "price no longer quoted (0 or missing)",
    };
  }
  return { status: "alive", checks: { liquidity, activity, quoted }, reason: null };
}

/** Alive test at a different reserve threshold (sensitivity table). */
export function evaluateAliveAtReserve(
  input: PoolStatusInput,
  reserveMinUsd: number,
): boolean {
  const present = input.presentInApi !== false;
  if (!present) return false;
  const reserve = input.reserveInUsd ?? 0;
  const volume = input.volumeUsdH24 ?? 0;
  const tx = input.txH24 ?? 0;
  const price = input.priceUsd ?? 0;
  return (
    reserve >= reserveMinUsd &&
    (volume >= VOLUME_MIN_USD || tx >= TX_MIN) &&
    price > 0
  );
}

/** Age of a pool in hours, from its creation timestamp to `now`. */
export function ageHours(poolCreatedAt: string, now: Date = new Date()): number {
  const born = new Date(poolCreatedAt).getTime();
  if (Number.isNaN(born)) return NaN;
  return (now.getTime() - born) / 3_600_000;
}

/** Age in whole days (floor), for cohort buckets. */
export function ageDays(poolCreatedAt: string, now: Date = new Date()): number {
  return Math.floor(ageHours(poolCreatedAt, now) / 24);
}

/**
 * Status of a token at a target age T (days): "alive" / "dead" if the token
 * is at least T days old and was measured at that age, "pending" if it is
 * not yet T days old (cannot be judged yet).
 */
export function statusAtAge(
  poolCreatedAt: string,
  evaluation: AliveEvaluation,
  targetAgeDays: number,
  now: Date = new Date(),
): AliveStatus {
  if (ageDays(poolCreatedAt, now) < targetAgeDays) return "pending";
  return evaluation.status;
}

export interface CohortRow {
  /** Number of tokens in the cohort. */
  total: number;
  alive: number;
  dead: number;
  /** Tokens not yet old enough to judge at this age. */
  pending: number;
  /** dead / (alive + dead). Null when nothing is judgeable yet. */
  deadRate: number | null;
  aliveRate: number | null;
}

/** Aggregate one cohort's rows into totals + rates. */
export function summarizeCohort(statuses: AliveStatus[]): CohortRow {
  let alive = 0;
  let dead = 0;
  let pending = 0;
  for (const s of statuses) {
    if (s === "alive") alive++;
    else if (s === "dead") dead++;
    else pending++;
  }
  const judged = alive + dead;
  return {
    total: statuses.length,
    alive,
    dead,
    pending,
    deadRate: judged > 0 ? dead / judged : null,
    aliveRate: judged > 0 ? alive / judged : null,
  };
}

/** Median of a list of numbers (null when empty). */
export function median(values: number[]): number | null {
  const xs = [...values].sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

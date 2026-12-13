/**
 * Shared data types — the registry, snapshots and aggregates that the
 * collector writes and the Astro pages read. The survival/aggregation/UI
 * layers only ever see these shapes; they never know which API produced them.
 */

export interface TrackedToken {
  mint: string;
  symbol: string | null;
  name: string | null;
  firstPoolAddress: string;
  firstPoolCreatedAt: string;
  launchpad: string;
  launchpadConfidence: "dex" | "category" | "unknown";
  migratedToDex: string | null;
  cohortDate: string;
  /** Latest known status (from the newest snapshot). */
  status: "alive" | "dead" | "pending";
  firstSeenAt: string;
  lastSeenAt: string;
  /** Enrichment from token info (scripts/enrich.ts; optional). */
  categories?: string[];
  gtCategoryIds?: string[];
  gtScore?: number | null;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  isHoneypot?: string | null;
  enrichedAt?: string;
}

export interface SnapshotRow {
  date: string;
  poolAddress: string;
  mint: string;
  ageHours: number;
  reserveInUsd: number;
  volumeUsdH24: number;
  txH24: number;
  priceUsd: number;
  alive: boolean;
}

export interface LaunchpadRow {
  launchpad: string;
  tokensBorn: number;
  alive1d: number | null;
  alive7d: number | null;
  alive30d: number | null;
  deadRate: number | null;
  medianReserveUsd: number | null;
  medianVolumeUsdH24: number | null;
}

export interface CohortDayRow {
  cohortDate: string;
  tokensBorn: number;
  alive1d: number | null;
  alive7d: number | null;
  alive30d: number | null;
}

export interface CurvePoint {
  /** Age in days. */
  ageDays: number;
  /** Share alive among tokens judged at this age. Null when none judgeable. */
  aliveRate: number | null;
  judged: number;
}

export interface SpotlightToken {
  mint: string;
  symbol: string | null;
  name: string | null;
  launchpad: string;
  ageDays: number;
  reserveInUsd: number;
  volumeUsdH24: number;
  poolAddress: string;
}

export interface Aggregates {
  generatedAt: string;
  /** Where the numbers came from (honest label, shown in the UI). */
  source: string;
  sourceDetail: string;
  /** Endpoint + value + timestamp citations for headline numbers. */
  citations?: { metric: string; value: number | null; endpoint: string; observedAt: string }[];
  kpis: {
    tokensTracked: number;
    aliveNow: number | null;
    alive1d: number | null;
    alive7d: number | null;
    alive30d: number | null;
    deadRate: number | null;
    medianDeathAgeDays: number | null;
    snapshotsDays: number;
    /** How many tokens were judgeable at each age (small-n warning). */
    judgedNow: number;
    judged1d: number;
    judged7d: number;
    judged30d: number;
  };
  /** Sensitivity: alive rate at $100 / $1,000 / $5,000 reserve thresholds. */
  sensitivity: { reserveMinUsd: number; aliveRate: number | null; judged: number }[];
  launchpads: LaunchpadRow[];
  cohortsByDay: CohortDayRow[];
  curve: {
    crossSectional: CurvePoint[];
    longitudinal: CurvePoint[];
    longitudinalNote: string;
  };
  freshDeaths: SpotlightToken[];
  survivors: SpotlightToken[];
}

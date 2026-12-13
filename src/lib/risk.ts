/**
 * Risk signals — authority snapshot-diff + holder concentration.
 *
 * Applied 2026-12-12 from research findings C4/C5 (patterns only; no
 * third-party code copied — Strata MCP has no detected licence and its
 * paid x402 endpoint is never called; the Solana hardening PR was an
 * unmerged pattern reference).
 *
 * Honesty rules baked in:
 * - Authority diff only compares tokens enriched in BOTH snapshots.
 *   Unenriched tokens are "unknown", never silently "safe".
 * - Holder concentration aggregates per OWNER, not per token account,
 *   so one owner split across many accounts cannot hide concentration.
 * - Supply we did not observe gets a conservative (worst-case) bound:
 *   all unobserved supply is assumed to belong to the largest owner.
 * - Fail-closed: missing critical data returns status "unknown" with
 *   null scores instead of a partial score that looks complete.
 */

export interface AuthorityState {
  mint: string;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  enrichedAt?: string;
}

export type AuthorityChangeKind =
  | "freeze_returned" // null -> set: freeze power came back (rug-early signal)
  | "mint_returned" // null -> set: mint power came back
  | "freeze_renounced" // set -> null
  | "mint_renounced" // set -> null
  | "freeze_changed" // set -> different set
  | "mint_changed"; // set -> different set

export interface AuthorityChange {
  mint: string;
  kind: AuthorityChangeKind;
  from: string | null;
  to: string | null;
}

export interface AuthorityDiff {
  compared: number; // enriched in both snapshots
  unknown: number; // missing enrichment in either snapshot
  changes: AuthorityChange[];
  /** Tokens whose authority power returned after renounce (highest risk). */
  returned: AuthorityChange[];
}

function diffField(
  mint: string,
  field: "mint" | "freeze",
  from: string | null,
  to: string | null,
  out: AuthorityChange[],
): void {
  if (from === to) return;
  const kind: AuthorityChangeKind =
    from === null
      ? field === "freeze"
        ? "freeze_returned"
        : "mint_returned"
      : to === null
        ? field === "freeze"
          ? "freeze_renounced"
          : "mint_renounced"
        : field === "freeze"
          ? "freeze_changed"
          : "mint_changed";
  out.push({ mint, kind, from, to });
}

/**
 * Diff mint/freeze authority between two enrichment snapshots.
 * A token counts as compared only when enrichedAt is present in both;
 * otherwise it is unknown (fail-closed, never assumed unchanged).
 */
export function diffAuthorities(
  before: AuthorityState[],
  after: AuthorityState[],
): AuthorityDiff {
  const beforeByMint = new Map(before.map((t) => [t.mint, t]));
  const changes: AuthorityChange[] = [];
  let compared = 0;
  let unknown = 0;
  for (const now of after) {
    const prev = beforeByMint.get(now.mint);
    if (!prev || !prev.enrichedAt || !now.enrichedAt) {
      unknown++;
      continue;
    }
    compared++;
    diffField(now.mint, "mint", prev.mintAuthority ?? null, now.mintAuthority ?? null, changes);
    diffField(now.mint, "freeze", prev.freezeAuthority ?? null, now.freezeAuthority ?? null, changes);
  }
  return {
    compared,
    unknown,
    changes,
    returned: changes.filter((c) => c.kind.endsWith("_returned")),
  };
}

export interface HolderAccount {
  /** Token account address. */
  account: string;
  /** Owner wallet of the token account. Required for aggregation. */
  owner: string | null;
  /** Balance in token units (same unit as totalSupply). */
  balance: number;
}

export interface Concentration {
  status: "ok" | "unknown";
  reason: string | null;
  ownersObserved: number;
  /** Share of total supply held by the largest owner (observed only). */
  top1Share: number | null;
  /** Share held by the 10 largest owners (observed only). */
  top10Share: number | null;
  /**
   * Conservative top-1 bound: observed top owner PLUS all unobserved
   * supply, as if one hidden owner held the rest. Never below top1Share.
   */
  top1ShareConservative: number | null;
  /** Fraction of supply covered by the observed accounts (0..1). */
  supplyCoverage: number | null;
}

/**
 * Owner-aggregated holder concentration with a conservative bound for
 * unobserved supply. Fail-closed: no supply, no accounts, negative
 * balances, or any account without an owner -> status "unknown".
 */
export function holderConcentration(
  accounts: HolderAccount[],
  totalSupply: number | null,
): Concentration {
  const unknown = (reason: string): Concentration => ({
    status: "unknown",
    reason,
    ownersObserved: 0,
    top1Share: null,
    top10Share: null,
    top1ShareConservative: null,
    supplyCoverage: null,
  });
  if (totalSupply === null || !Number.isFinite(totalSupply) || totalSupply <= 0) {
    return unknown("total supply missing or non-positive");
  }
  if (accounts.length === 0) return unknown("no holder accounts observed");
  const byOwner = new Map<string, number>();
  let observed = 0;
  for (const a of accounts) {
    if (!a.owner) return unknown(`account ${a.account} has no owner`);
    if (!Number.isFinite(a.balance) || a.balance < 0) {
      return unknown(`account ${a.account} has invalid balance`);
    }
    byOwner.set(a.owner, (byOwner.get(a.owner) ?? 0) + a.balance);
    observed += a.balance;
  }
  if (observed > totalSupply * 1.000001) {
    return unknown("observed balances exceed total supply");
  }
  const shares = [...byOwner.values()]
    .map((b) => b / totalSupply)
    .sort((x, y) => y - x);
  const unobservedShare = Math.max(0, 1 - observed / totalSupply);
  return {
    status: "ok",
    reason: null,
    ownersObserved: byOwner.size,
    top1Share: shares[0] ?? 0,
    top10Share: shares.slice(0, 10).reduce((s, x) => s + x, 0),
    top1ShareConservative: (shares[0] ?? 0) + unobservedShare,
    supplyCoverage: observed / totalSupply,
  };
}

/**
 * Offline tests for src/lib/risk.ts — run: npx tsx scripts/test-risk.ts
 * No network, no key. Exits non-zero on any failure.
 */
import { diffAuthorities, holderConcentration } from "../src/lib/risk.js";
import { isAuthError } from "./trace.js";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
  if (!cond) failures++;
}
const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-9;

// --- authority diff ---
const before = [
  { mint: "A", mintAuthority: null, freezeAuthority: null, enrichedAt: "2026-12-11T00:00:00Z" },
  { mint: "B", mintAuthority: "AuthB", freezeAuthority: null, enrichedAt: "2026-12-11T00:00:00Z" },
  { mint: "C", mintAuthority: null, freezeAuthority: null }, // never enriched
  { mint: "D", mintAuthority: "AuthD", freezeAuthority: "AuthD", enrichedAt: "2026-12-11T00:00:00Z" },
];
const after = [
  { mint: "A", mintAuthority: null, freezeAuthority: "Sneaky", enrichedAt: "2026-12-12T00:00:00Z" },
  { mint: "B", mintAuthority: null, freezeAuthority: null, enrichedAt: "2026-12-12T00:00:00Z" },
  { mint: "C", mintAuthority: "AuthC", freezeAuthority: null, enrichedAt: "2026-12-12T00:00:00Z" },
  { mint: "D", mintAuthority: "AuthD", freezeAuthority: "AuthD", enrichedAt: "2026-12-12T00:00:00Z" },
];
const d = diffAuthorities(before, after);
check("compared=3 unknown=1 (C fail-closed)", d.compared === 3 && d.unknown === 1);
check("freeze_returned detected for A", d.returned.length === 1 && d.returned[0].mint === "A");
check("mint_renounced detected for B", d.changes.some((c) => c.mint === "B" && c.kind === "mint_renounced"));
check("unchanged D produces no change", !d.changes.some((c) => c.mint === "D"));

// --- holder concentration: one owner split across accounts ---
const split = holderConcentration(
  [
    { account: "a1", owner: "whale", balance: 30 },
    { account: "a2", owner: "whale", balance: 30 },
    { account: "a3", owner: "whale", balance: 30 },
    { account: "b1", owner: "small", balance: 10 },
  ],
  100,
);
check("owner-aggregated top1 = 0.90 (not 0.30 per-account)", near(split.top1Share, 0.9));
check("full coverage conservative = top1", near(split.top1ShareConservative, 0.9));

// --- unobserved supply conservative bound ---
const partial = holderConcentration(
  [
    { account: "a1", owner: "whale", balance: 20 },
    { account: "b1", owner: "small", balance: 10 },
  ],
  100,
);
check("partial coverage 0.30", near(partial.supplyCoverage, 0.3));
check("conservative top1 = 0.20 + 0.70 unobserved = 0.90", near(partial.top1ShareConservative, 0.9));

// --- fail-closed cases ---
check("missing supply -> unknown", holderConcentration([{ account: "a", owner: "o", balance: 1 }], null).status === "unknown");
check("ownerless account -> unknown", holderConcentration([{ account: "a", owner: null, balance: 1 }], 100).status === "unknown");
check("observed > supply -> unknown", holderConcentration([{ account: "a", owner: "o", balance: 101 }], 100).status === "unknown");
check("no accounts -> unknown", holderConcentration([], 100).status === "unknown");

check("401 degrades", isAuthError(new Error("GET /x -> HTTP 401: no key")));
check("403 degrades", isAuthError(new Error("HTTP 403")));
check("429 does not degrade (retry path)", !isAuthError(new Error("HTTP 429")));
check("500 does not degrade", !isAuthError(new Error("HTTP 500")));
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Aggregates, TrackedToken, SnapshotRow } from "./types";

const DATA = join(process.cwd(), "data");

export function loadAggregates(): Aggregates {
  return JSON.parse(readFileSync(join(DATA, "aggregates.json"), "utf8"));
}

export function loadPools(): TrackedToken[] {
  const p = join(DATA, "pools.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as TrackedToken[]) : [];
}

export function loadSnapshot(date: string): SnapshotRow[] {
  const p = join(DATA, "snapshots", `${date}.json`);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as SnapshotRow[]) : [];
}

export function loadCandles(mint: string): { candles: [number, number, number, number, number, number][]; fetchedAt: string } | null {
  const p = join(DATA, "candles", `${mint}.json`);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as { candles: [number, number, number, number, number, number][]; fetchedAt: string }) : null;
}

export function loadAllSnapshots(): { date: string; rows: SnapshotRow[] }[] {
  const dir = join(DATA, "snapshots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({
      date: f.replace(".json", ""),
      rows: JSON.parse(readFileSync(join(dir, f), "utf8")) as SnapshotRow[],
    }));
}

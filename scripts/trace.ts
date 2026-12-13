/** Execution trace for one collector run — committed as data/run-trace.json.
 * Records step, endpoint (path only, never the API key), status and
 * timestamps so any published number can be traced to the run that made it.
 * Degradation (e.g. HTTP 401/403 from the Pro endpoint) is recorded, not
 * hidden: the run continues on the public intake and says so. */
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export interface TraceStep {
  step: string;
  endpoint: string | null;
  status: "ok" | "degraded" | "skipped" | "failed";
  detail: string;
  startedAt: string;
  finishedAt: string;
}

export function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /HTTP 40[13]\b/.test(msg) || /requires an Analyst key/.test(msg);
}

export class RunTrace {
  startedAt = new Date().toISOString();
  steps: TraceStep[] = [];
  degraded = false;

  async step<T>(step: string, endpoint: string | null, fn: () => Promise<T> | T): Promise<T> {
    const startedAt = new Date().toISOString();
    try {
      const out = await fn();
      this.steps.push({ step, endpoint, status: "ok", detail: "", startedAt, finishedAt: new Date().toISOString() });
      return out;
    } catch (err) {
      this.steps.push({
        step, endpoint, status: "failed",
        detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
        startedAt, finishedAt: new Date().toISOString(),
      });
      this.write("failed");
      throw err;
    }
  }

  note(step: string, endpoint: string | null, status: TraceStep["status"], detail: string) {
    if (status === "degraded") this.degraded = true;
    const now = new Date().toISOString();
    this.steps.push({ step, endpoint, status, detail, startedAt: now, finishedAt: now });
  }

  write(outcome: "ok" | "degraded" | "failed") {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const trace = {
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      outcome: outcome === "ok" && this.degraded ? "degraded" : outcome,
      missingRules: [
        "Missing/null fields are never imputed: rates over an empty judged set are null, not 0.",
        "A pool absent from the API counts as dead (vanishing is the death signal), not missing.",
        "Unenriched tokens (null gtScore/authorities) are excluded from authority/holder signals, shown as unknown.",
        "On HTTP 401/403 the collector degrades to the public intake and labels the run degraded; it never relabels public data as Pro.",
      ],
      steps: this.steps,
    };
    writeFileSync(join(root, "data", "run-trace.json"), JSON.stringify(trace, null, 2) + "\n");
    return trace;
  }
}

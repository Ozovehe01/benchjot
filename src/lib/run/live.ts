// A background server run's live progress as the page sees it (shared by the run client and the cell's
// live training view; lib/server/background-runs.ts checks what the sandbox reports).

/** What a background run is doing right now (GET /api/runs/[id]; lib/server/background-runs.ts). */
export interface LiveRun {
  phase: "running" | "saving";
  elapsedSec: number;
  line: string;
  /** The numbers logged so far, per name: [step, value] (log() or a Trainer's printed losses). */
  series?: Record<string, [number, number][]>;
  gpu?: { util: number; memUsedMiB: number; memTotalMiB: number };
}

/**
 * The progress a progress bar printed (tqdm, which Hugging Face and most PyTorch loops use):
 * " 45%|████▌     | 450/1000 [01:00<01:13, 7.50it/s]" is 450 of 1000 with 1:13 left. null otherwise.
 */
export function progressOf(line: string): { done: number; total: number; left: string | null } | null {
  const m = /(\d+)\/(\d+) \[[\d:]+(?:<([\d:]+|\?))?/.exec(line);
  if (!m) return null;
  const done = Number(m[1]), total = Number(m[2]);
  if (!(total > 0) || done > total) return null;
  return { done, total, left: m[3] && m[3] !== "?" ? m[3] : null };
}

/** The series shown first: a loss when there is one (what a trainer watches), else the first logged. */
export function firstSeries(names: string[]): string | null {
  return names.find((n) => n === "loss") ?? names.find((n) => /loss/i.test(n)) ?? names[0] ?? null;
}

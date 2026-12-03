// Server-side only: background server runs (rows in public.server_runs; supabase/migrations/
// 20261118030000_server_runs.sql). Shared by /api/runs (start), /api/runs/[id] (status, stop) and
// /api/runs/[id]/complete (the sandbox sending its result).
import { createHash, randomBytes } from "node:crypto";
import type { RunMeta, ServerRunResponse } from "@/lib/run/server-languages";

export type RunStatus = "running" | "done" | "stopped" | "failed";

/** A run as the page sees it (GET /api/runs/[id], and the start answer). */
interface RunState {
  id: string;
  status: RunStatus;
  startedAt: string;
  limitSec: number;
  notice?: string;
  /** When done: the run, until the page saves it as the cell's last run. */
  result?: ServerRunResponse | null;
  /** When failed: why. */
  error?: string;
  /** While running: what it is doing right now (absent until the machine has started the code). */
  live?: LiveStatus;
}

/** A run's progress as its sandbox reports it. */
interface LiveStatus {
  phase: "running" | "saving";
  /** Seconds the user's code has run. */
  elapsedSec: number;
  /** The code's latest line of output ("" when none yet). */
  line: string;
  /** The numbers the code has logged so far, per name: [step, value] points (bj_job.py LiveSeries). */
  series?: Record<string, [number, number][]>;
  /** The GPU's use now, when the run has one. */
  gpu?: { util: number; memUsedMiB: number; memTotalMiB: number };
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The status file's series, kept only where well formed: at most 6 names, 200 points each. */
function toSeries(raw: unknown): LiveStatus["series"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, [number, number][]> = {};
  for (const [name, pts] of Object.entries(raw).slice(0, 6)) {
    if (!Array.isArray(pts)) continue;
    const kept = pts.slice(-200).filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]));
    if (kept.length) out[name.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 60)] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

function toGpu(raw: unknown): LiveStatus["gpu"] {
  if (!raw || typeof raw !== "object") return undefined;
  const g = raw as Record<string, unknown>;
  return finite(g.util) && finite(g.memUsedMiB) && finite(g.memTotalMiB) && g.memTotalMiB > 0 ? { util: g.util, memUsedMiB: g.memUsedMiB, memTotalMiB: g.memTotalMiB } : undefined;
}

/** A sandbox's status file as a LiveStatus, or null when it isn't one (it's the sandbox's own text: never trusted). */
export function toLiveStatus(raw: unknown): LiveStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.phase !== "running" && o.phase !== "saving") return null;
  const elapsed = typeof o.elapsedSec === "number" && Number.isFinite(o.elapsedSec) && o.elapsedSec >= 0 ? o.elapsedSec : 0;
  const line = typeof o.line === "string" ? o.line.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 160) : "";
  const series = toSeries(o.series);
  const gpu = toGpu(o.gpu);
  return { phase: o.phase, elapsedSec: elapsed, line, ...(series ? { series } : {}), ...(gpu ? { gpu } : {}) };
}

/** Seconds past its time limit a run may take to send its result (image start, upload) before it counts as lost. */
const RESULT_GRACE_SEC = 300;

/** A run's one-time token (sent to its sandbox) and the hash kept in the database. */
export function newRunToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("hex");
  return { token, hash: tokenHash(token) };
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Whether a still-"running" row is past the time its result could still arrive. */
export function overdue(startedAt: string, limitSec: number, now = Date.now()): boolean {
  return now > Date.parse(startedAt) + (limitSec + RESULT_GRACE_SEC) * 1000;
}

/** Where the app is reachable from a sandbox: APP_ORIGIN when set (a custom domain), else the request's own origin. */
export function appOrigin(request: Request): string {
  return (process.env.APP_ORIGIN ?? new URL(request.url).origin).replace(/\/+$/, "");
}

/** The database row's columns as a RunState. */
export function toRunState(row: {
  id: string;
  status: RunStatus;
  started_at: string;
  limit_sec: number;
  notice: string | null;
  result: unknown;
  error: string | null;
}): RunState {
  return {
    id: row.id,
    status: row.status,
    startedAt: row.started_at,
    limitSec: row.limit_sec,
    ...(row.notice ? { notice: row.notice } : {}),
    ...(row.status === "done" ? { result: (row.result as ServerRunResponse | null) ?? null } : {}),
    ...(row.error ? { error: row.error } : {}),
  };
}

export type { RunMeta };

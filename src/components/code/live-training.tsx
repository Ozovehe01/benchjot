"use client";
// The live training view under a running server cell: the numbers the code logs as it goes (log(),
// or the losses a Hugging Face Trainer prints) drawn as they arrive, the progress bar's count and
// time left, and the GPU's use. It shows only while the run goes; the finished run keeps its
// logged values in the note's Runs table.
import { useState } from "react";
import { formatLogged } from "@/lib/run/logged";
import { firstSeries, progressOf, type LiveRun } from "@/lib/run/live";
import { cn } from "@/lib/ui/format";

export function LiveTraining({ live }: { live: LiveRun }) {
  const names = Object.keys(live.series ?? {});
  const [picked, setPicked] = useState<string | null>(null);
  const name = picked && names.includes(picked) ? picked : firstSeries(names);
  const progress = progressOf(live.line);
  const gpu = live.gpu;
  if (!name && !progress && !gpu) return null;

  return (
    <section aria-label="Training progress" className="card mt-3 px-4 pb-3 pt-3.5 sm:px-5">
      {(progress || gpu) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
          {progress && (
            <div className="flex min-w-[12rem] flex-1 items-center gap-3">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-tint" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Progress">
                <div className="h-full rounded-full bg-fg transition-[width] duration-500" style={{ width: `${(100 * progress.done) / progress.total}%` }} />
              </div>
              <span className="shrink-0 font-mono tabular-nums">
                {progress.done}/{progress.total}
                {progress.left ? ` · ${progress.left} left` : ""}
              </span>
            </div>
          )}
          {gpu && (
            <span className="shrink-0 font-mono tabular-nums">
              GPU {Math.round(gpu.util)}% · {(gpu.memUsedMiB / 1024).toFixed(1)}/{(gpu.memTotalMiB / 1024).toFixed(0)} GB
            </span>
          )}
        </div>
      )}
      {name && <SeriesChart name={name} points={live.series![name]!} names={names} onPick={setPicked} className={progress || gpu ? "mt-3" : ""} />}
    </section>
  );
}

/** One logged number over the run's steps: the same 2px line as the note's Runs chart, latest value on the right. */
function SeriesChart({ name, points, names, onPick, className }: { name: string; points: [number, number][]; names: string[]; onPick: (n: string) => void; className?: string }) {
  const W = 640, H = 120, PX = 4, PT = 10, PB = 10;
  const last = points.at(-1)!;
  const values = points.map((p) => p[1]);
  let lo = Math.min(...values), hi = Math.max(...values);
  if (lo === hi) (lo -= Math.abs(lo) * 0.05 || 1, hi += Math.abs(hi) * 0.05 || 1);
  const first = points[0]![0], span = Math.max(1, last[0] - first);
  const x = (s: number) => PX + ((s - first) * (W - 2 * PX)) / span;
  const y = (v: number) => PT + ((hi - v) * (H - PT - PB)) / (hi - lo);
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");

  return (
    <figure className={className}>
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] text-muted">
          <span className="font-mono text-fg">{name}</span> <span className="font-mono tabular-nums text-fg">{formatLogged(last[1])}</span>
          <span className="text-faint"> · {last[0] + 1} logged</span>
        </span>
        {names.length > 1 && (
          <span role="group" aria-label="Logged value" className="flex flex-wrap gap-1">
            {names.map((n) => (
              <button key={n} type="button" aria-pressed={n === name} onClick={() => onPick(n)} className={cn("rounded-full px-2.5 py-1 font-mono text-[11px] transition-colors", n === name ? "bg-fg text-bg" : "bg-tint text-muted hover:text-fg")}>
                {n}
              </button>
            ))}
          </span>
        )}
      </figcaption>
      {points.length > 1 ? (
        <div className="relative mt-2 pr-14">
          <svg viewBox={`0 0 ${W} ${H}`} className="block h-[120px] w-full text-fg" preserveAspectRatio="none" role="img" aria-label={`${name} over ${last[0] + 1} steps, now ${formatLogged(last[1])}`}>
            <path d={d} fill="none" stroke="currentColor" strokeOpacity={0.85} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <span className="absolute right-0 top-1 w-12 truncate text-right font-mono text-[11px] tabular-nums text-faint">{formatLogged(hi)}</span>
          <span className="absolute bottom-1 right-0 w-12 truncate text-right font-mono text-[11px] tabular-nums text-faint">{formatLogged(lo)}</span>
        </div>
      ) : null}
    </figure>
  );
}

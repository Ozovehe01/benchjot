"use client";
// The Referee in the Assistant's answer (lib/ai/referee.ts): the standard it researched, with its sources,
// and each grade with its parts against the bar. The server sends them as plain lines (every app can
// show those); here they're read back and drawn. Presentational only.
import { REFEREE_PASS, RESULT_PASS, withRefereeViews, type RefereeView } from "@/lib/ai/referee";
import { cn } from "@/lib/ui/format";
import { IconCheck } from "../ui";
import { Markdown } from "../ui/markdown";

/** Markdown with the Referee's lines drawn as cards. */
export function WithReferee({ text }: { text: string }) {
  const pieces = withRefereeViews(text);
  if (pieces.length === 1 && pieces[0]!.kind === "markdown") return <Markdown>{text}</Markdown>;
  return (
    <div className="space-y-3">
      {pieces.map((p, i) => (p.kind === "markdown" ? <Markdown key={i}>{p.text}</Markdown> : <RefereeCard key={i} view={p} />))}
    </div>
  );
}

export function RefereeCard({ view }: { view: RefereeView }) {
  if (view.kind === "research") return <ResearchCard view={view} />;
  if (view.kind === "grade") return <GradeCard view={view} />;
  return <p className="rounded-lg border border-line bg-raise px-3.5 py-2.5 text-sm text-muted">{view.text}</p>;
}

/** "scikit-learn.org · cross_validation": the site and the page, short enough for a chip. */
export function sourceLabel(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const page = (u.pathname.split("/").filter(Boolean).pop() ?? "").replace(/\.(html?|php|aspx?)$/i, "");
    return page ? `${host} · ${decodeURIComponent(page)}` : host;
  } catch {
    return url;
  }
}

const URL_IN_TEXT = /\(?(https?:\/\/[^\s)]+[^\s).,;:])\)?/g;

/** The text without its links, and the links: shown as chips under it, not as long URLs in it. */
function splitSources(text: string): { text: string; sources: string[] } {
  const sources: string[] = [];
  const rest = text.replace(URL_IN_TEXT, (_m, u: string) => (sources.push(u), "")).replace(/\s+([.,;:])/g, "$1").replace(/\s{2,}/g, " ").trim();
  return { text: rest, sources: [...new Set(sources)] };
}

function Sources({ urls }: { urls: readonly string[] }) {
  if (!urls.length) return null;
  return (
    <ul aria-label="Sources" className="flex flex-wrap gap-1.5">
      {urls.map((u) => (
        <li key={u} className="min-w-0 max-w-full">
          <a href={u} target="_blank" rel="noreferrer noopener" title={u} className="block max-w-[15rem] truncate rounded-md border border-line px-2 py-0.5 text-xs text-muted transition-colors hover:bg-tint hover:text-fg">
            {sourceLabel(u)}
          </a>
        </li>
      ))}
    </ul>
  );
}

function ResearchCard({ view }: { view: Extract<RefereeView, { kind: "research" }> }) {
  return (
    <section aria-label="The standard the Referee researched" className="space-y-2.5 rounded-lg border border-line bg-raise px-3.5 py-3">
      <header className="flex items-baseline justify-between gap-3">
        <h3 className="text-xs font-medium text-fg">Standard</h3>
        <p className="text-xs tabular-nums text-faint">
          {view.lookups} web {view.lookups === 1 ? "lookup" : "lookups"}
          {view.kept ? " · kept in memory" : ""}
        </p>
      </header>
      {view.target && <p className="text-sm leading-relaxed text-fg">{view.target}</p>}
      <Sources urls={view.sources} />
    </section>
  );
}

const STATE_LABEL = { accepted: "Accepted", "sent back": "Sent back", guiding: "Guiding it through", short: "Still short" } as const;

function GradeCard({ view }: { view: Extract<RefereeView, { kind: "grade" }> }) {
  const accepted = view.state === "accepted";
  const said = splitSources(view.text);
  return (
    <section aria-label={`Referee review: ${view.score} out of 100, ${STATE_LABEL[view.state].toLowerCase()}`} className="space-y-3 rounded-lg border border-line bg-raise px-3.5 py-3">
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs">
          <h3 className="font-medium text-fg">Referee</h3>
          <span className={cn("inline-flex items-center gap-1", accepted ? "text-ok" : view.state === "guiding" ? "text-muted" : "text-fail")}>
            {accepted ? <IconCheck className="size-3.5" /> : <span aria-hidden className="size-1.5 rounded-full bg-current" />}
            {STATE_LABEL[view.state]}
          </span>
        </div>
        <p className="tabular-nums leading-none">
          <span className="text-2xl font-semibold tracking-tight text-fg">{view.score}</span>
          <span className="text-xs text-faint">/100</span>
        </p>
      </header>
      {view.parts.length > 0 && (
        <dl className="grid grid-cols-[4.75rem_1fr_2.75rem] items-center gap-x-2.5 gap-y-1.5">
          {view.parts.map((p) => {
            const low = p.got < p.most * 0.6 || (p.name === "result" && p.got < RESULT_PASS);
            return (
              <div key={p.name} className="contents">
                <dt className="text-xs capitalize text-muted">{p.name}</dt>
                <dd className="relative h-1.5 rounded-full bg-line" aria-hidden>
                  <span className={cn("absolute inset-y-0 left-0 rounded-full", low ? "bg-fail" : "bg-fg/85")} style={{ width: `${Math.min(100, (p.got / p.most) * 100)}%` }} />
                  {p.name === "result" && <span title={`Needs ${RESULT_PASS}+`} className="absolute -inset-y-1 w-0.5 rounded-full bg-fg/60 ring-2 ring-bg" style={{ left: `${(RESULT_PASS / p.most) * 100}%` }} />}
                </dd>
                <dd className="text-right text-xs tabular-nums text-muted">
                  <span className="sr-only">{p.name}: </span>
                  {p.got}/{p.most}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {said.text && (
        <div className="break-words text-sm leading-relaxed text-muted [&_.prose-notes]:text-muted">
          <Markdown>{said.text}</Markdown>
        </div>
      )}
      <Sources urls={said.sources} />
      {!accepted && <p className="text-xs text-faint">Passes at {REFEREE_PASS}, with the result {RESULT_PASS}+ of 25.</p>}
    </section>
  );
}

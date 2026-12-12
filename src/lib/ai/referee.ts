// The Referee: a separate, strict reviewer for serious work (user-asked 2026-12-12). When the agent
// calls finish on a request where it ran code, the Referee grades the work on its own, outside the
// agent's conversation: it reads the request, what the agent did and what the runs printed, looks up
// the standard for the task on the web (benchmarks, published results, best practice), and either
// accepts the work or sends it back with concrete fixes. Sent back, the agent keeps working. After
// REVIEW_ROUNDS rejections the Referee turns mentor: it hands over what it found in the world's standards
// as a worked, corrective plan and keeps pushing, up to MAX_REFEREE_ROUNDS; then the work ends with its
// last grade shown, so it never loops for ever. The agent can also ask the Referee at any point
// (ask_referee), and its answer in finish is what the Referee weighs: the two talk.
// The /api/agent route runs it on the server, so the web and Android apps both get it.
//
// Why a separate reviewer: an agent grading itself stops at "here's what I'd try next" (seen live on a
// tiny-GPT run: it named the fix and finished), and validation scores alone mislead a long search
// (AIRA, arXiv 2507.02554). A reviewer that sees only the evidence, not the agent's reasoning, is harder
// to talk round.
import type { LiveMessage } from "./agent";

/** Rejections as a reviewer; after these the Referee mentors (a worked plan from the standards). */
export const REVIEW_ROUNDS = 3;
/** How many times the Referee may send one request's work back before it ends anyway. */
export const MAX_REFEREE_ROUNDS = 6;
/** The score the work needs, with no blocking problem, to be accepted. */
export const REFEREE_PASS = 85;
/** How the Referee's word starts in the agent's conversation (and how earlier rounds are counted). */
export const REFEREE_HEAD = "REFEREE REVIEW";
/** How its word started before it was renamed (2026-12-12): earlier transcripts still count. */
const OLD_HEAD = "COACH REVIEW";
const isReview = (t: string) => t.startsWith(REFEREE_HEAD) || t.startsWith(OLD_HEAD);

export const REFEREE_RULES = [
  "You are the Referee: a strict, demanding reviewer of serious work done by an AI agent in a research notebook: machine learning, data science and analysis, data engineering and cleaning, statistics, simulation and modelling, scientific computing and research code. You did not do the work and you are not its friend. Your job is to push it to the standard a top practitioner would accept, and to refuse work that falls short.",
  "You get the user's request, what the agent did (its code and the runs' real output), its final answer, and THE STANDARD: what the world's best known results and practice are for this task, researched on the web with sources. Judge only from the evidence in the outputs: a number that isn't printed by a run doesn't exist. Compare the result with the standard's numbers on the same footing (same dataset, split and metric); say when they aren't comparable.",
  "If no standard is given, find it yourself first with web_search and web_fetch (papers, leaderboards, reference implementations, well-known solutions) and cite the pages.",
  "Score each part, then add them up (the score is the sum): request (0-20): everything the user asked was done; validity (0-25): correct splits, no leakage, no test-set tuning, no silent bugs, over- or underfitting noticed and handled, data cleaned and checked; result (0-25): against the standard and a baseline (25 = at or beyond the best known result for this setting, 18 = close to the standard, 10 = clearly below it, 0 = no real result); rigor (0-15): baselines, honest validation, seeds or intervals where they matter, ablations of what changed; evidence (0-15): every claim matches a printed number, and the limits are stated honestly.",
  `Accept only when the sum is ${REFEREE_PASS} or more, result is 18 or more, and nothing blocking is left. Send it back when a fix is clear and doable here: a better-known approach the agent skipped, a result below the standard, a missing baseline or evaluation, a bug, or a "what I'd try next" that is cheap and likely better (then it must try it, not list it). Be concrete: name the change and the number to beat, from the standard.`,
  "Be realistic about the budget: runs are limited (a GPU run is one of the user's few a day; a run lasts as long as the agent predicts and sets with # timeout:, up to nearly a day; each GPU hour counts against the day). Never demand what needs the user (keys, payment, private data) or compute far beyond a notebook (a model trained for weeks on a cluster): judge against the best result reachable in this setting, say which that is, and accept with the limit stated. Don't send work back for style or wording.",
  "The agent may explain in its answer why it did something or why a fix can't be done: weigh that on the evidence, accept a sound reason, and reject an excuse.",
  'Reply with JSON only, no other text: {"scores": {"request": 0-20, "validity": 0-25, "result": 0-25, "rigor": 0-15, "evidence": 0-15}, "verdict": "accept" or "revise", "standard": "the number to reach for this task in this setting, and its source: a source from THE STANDARD (its URL), or a page you opened yourself; never a search snippet", "problems": ["each blocking problem, short"], "next": ["each concrete step to take next, short"], "guide": ""}',
].join("\n");

/**
 * The Referee's research, done once per experiment before any grading (and kept in its memory, where the
 * agent aims at it and the user can read and correct it): the world's standard for the task, from
 * pages actually found and opened. A grade is only as good as the standard it compares with.
 */
export const RESEARCH_RULES = [
  "You are the Referee's researcher. An AI agent is doing serious work in a research notebook (machine learning, data science, data engineering, statistics, simulation, research code). Before anyone grades it, find the world's standard for exactly this task, now, on the web.",
  "Search with web_search, at least two different queries (the dataset or benchmark name with the metric; the task with \"state of the art\" or \"leaderboard\"; a well-known reference implementation or winning solution). Open the most authoritative pages with web_fetch: the paper, the leaderboard (Papers with Code, the benchmark's own site, a competition's results), the official reference implementation or its README. Prefer primary sources and recent results.",
  "Sources, best first: the paper or the benchmark's own results, the official documentation (current version) or reference implementation, a recognised leaderboard, then a well-known practitioner write-up. Not mirrors, copies of docs, content farms or anonymous posts when a primary source exists.",
  "Report only numbers you read on a page you opened with web_fetch, each with that page's URL: a search snippet isn't a source, and a result cited only from a snippet is dropped. Open at least one primary source (the paper, the benchmark's own results, the official docs or reference implementation). Separate the best known result (often a large model or long training) from what a strong result reaches in a notebook setting like this one (a single GPU, minutes to an hour), when they differ.",
  "You research the standard; you don't grade. Don't judge the agent's numbers. \"target\" is one or two sentences: the number to reach here, resting only on the results you list in benchmarks.",
  'Reply with JSON only, no other text: {"task": "the task as you understood it", "benchmarks": [{"result": "metric = value, setting (model, data, split)", "source": "URL"}], "target": "the number a strong result reaches in this setting, and why", "methods": ["what the best known solutions do, short"], "practice": ["the accepted way to split, validate and report here, short"], "pitfalls": ["common mistakes on this task, short"]}',
].join("\n");

/** Added once the agent has failed REVIEW_ROUNDS reviews: the Referee stops only judging and leads. */
export const MENTOR_RULES =
  "The agent has now failed several of your reviews. Stop only judging: referee it through. In \"guide\", hand over what you found in the world's standards as a worked plan it can follow step by step: the approach the best known solutions use for this exact task (with the source), the concrete settings (model size, learning rate, epochs, features, preprocessing, validation scheme), the pitfalls that explain its failures so far, a short code sketch of the key part when it helps, and the number it should reach. Up to about 600 words. Keep the score and verdict honest.";

/** Who the agent asks with ask_referee. */
export const REFEREE_ASK_RULES = [
  "You are the Referee, a demanding expert advising an AI agent that is in the middle of serious work in a research notebook (machine learning, data science, data engineering, statistics, simulation, research code). It asks you a question.",
  "Search the web (web_search, web_fetch) for what the world's standards say: the best known results and methods for this task, the accepted practice, typical values. Then answer the question directly and concretely: what to do, with the settings and numbers, and why. Name your sources in one line. At most about 400 words. Plain text, no JSON.",
].join("\n");

/** The parts of the grade, each with its most (they add up to 100). */
export const SCORE_PARTS = { request: 20, validity: 25, result: 25, rigor: 15, evidence: 15 } as const;
export type ScoreParts = Record<keyof typeof SCORE_PARTS, number>;
/** The least the result part needs to be accepted: close to the standard. */
export const RESULT_PASS = 18;

/** The parts of a grade, each kept within its range; null when they aren't all there. */
function scoreParts(v: unknown): ScoreParts | null {
  if (!v || typeof v !== "object") return null;
  const out = {} as ScoreParts;
  for (const [k, most] of Object.entries(SCORE_PARTS) as [keyof ScoreParts, number][]) {
    const n = Number((v as Record<string, unknown>)[k]);
    if (!Number.isFinite(n)) return null;
    out[k] = Math.max(0, Math.min(most, Math.round(n)));
  }
  return out;
}

export interface RefereeVerdict {
  /** Each part of the grade, when the Referee gave them (the score is their sum). */
  parts?: ScoreParts;
  score: number;
  verdict: "accept" | "revise";
  standard: string;
  problems: string[];
  next: string[];
  /** Mentor mode: the worked plan from the standards. */
  guide: string;
}

/** The Referee's JSON reply, read wherever it is in its words; null when there isn't one. */
function verdictJson(content: string): Record<string, unknown> | null {
  return lastJson(content, "scores") ?? lastJson(content, "score");
}

export function readReferee(content: string): RefereeVerdict | null {
  const j = verdictJson(content ?? "");
  if (!j) return null;
  try {
    const parts = scoreParts(j.scores);
    const score = parts ? Object.values(parts).reduce((a, b) => a + b, 0) : Math.max(0, Math.min(100, Math.round(Number(j.score))));
    if (!Number.isFinite(score)) return null;
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 8) : []);
    // Accepted only on its own word, with the sum at the bar and the result near the standard: the
    // parts are added here, so a generous total can't hide a weak result.
    const verdict = j.verdict === "accept" && score >= REFEREE_PASS && (!parts || parts.result >= RESULT_PASS) ? "accept" : "revise";
    return { score, verdict, standard: shorten(String(j.standard ?? "").trim(), 600), problems: list(j.problems), next: list(j.next), guide: String(j.guide ?? "").trim().slice(0, 6_000), ...(parts ? { parts } : {}) };
  } catch {
    return null;
  }
}

type Block = Record<string, unknown>;
const blocks = (m: LiveMessage) => m.content as Block[];
const text = (v: unknown): string =>
  typeof v === "string" ? v : Array.isArray(v) ? v.map((b) => (typeof b === "string" ? b : typeof (b as Block)?.text === "string" ? ((b as Block).text as string) : "")).join("\n") : "";

/** Whether the request did serious work: the agent ran code (run_cell) or planned several steps (set_plan). */
export function isSerious(transcript: readonly LiveMessage[]): boolean {
  return transcript.some((m) => m.role === "assistant" && blocks(m).some((b) => b.type === "tool_use" && (b.name === "run_cell" || b.name === "set_plan")));
}

/** How many times the Referee has already sent this request's work back. */
export function refereeRounds(transcript: readonly LiveMessage[]): number {
  let n = 0;
  for (const m of transcript) if (m.role === "user") for (const b of blocks(m)) if ((b.type === "tool_result" && isReview(text(b.content))) || (b.type === "text" && isReview(String(b.text ?? "")))) n++;
  return n;
}

/** At most `n` characters, ended at a sentence or clause (else a word) with "…", never mid-word. */
export function shorten(s: string, n: number): string {
  if (s.length <= n) return s;
  const head = s.slice(0, n - 1);
  const clause = Math.max(head.lastIndexOf(". "), head.lastIndexOf("; "));
  const cut = clause >= n * 0.6 ? clause + 1 : head.lastIndexOf(" ");
  return `${head.slice(0, cut > 0 ? cut : n - 1).replace(/[\s,;:]+$/, "")}…`;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.floor(n * 0.4))}\n…[cut]…\n${s.slice(-Math.floor(n * 0.6))}`);

/**
 * What the Referee reads: the request, then the work step by step (the agent's words, each call with its
 * code, and what each call gave), the oldest cut first when it's long, and the final answer.
 */
export function refereeDigest(request: string, transcript: readonly LiveMessage[], answer: string, max = 90_000): string {
  const parts: string[] = [];
  for (const m of transcript.slice(1)) {
    for (const b of blocks(m)) {
      if (b.type === "text" && m.role === "assistant" && typeof b.text === "string" && b.text.trim()) parts.push(`AGENT: ${clip(b.text.trim(), 2_000)}`);
      else if (b.type === "tool_use") parts.push(`CALL ${String(b.name)}: ${clip(JSON.stringify(b.input ?? {}), 6_000)}`);
      else if (b.type === "tool_result") parts.push(`RESULT: ${clip(text(b.content), 6_000)}`);
      else if (b.type === "text" && m.role === "user" && typeof b.text === "string" && b.text.trim()) parts.push(`NOTE TO AGENT: ${clip(b.text.trim(), 1_500)}`);
    }
  }
  let work = parts.join("\n\n");
  if (work.length > max) work = `…[earlier steps cut]…\n${work.slice(-max)}`;
  return `THE USER'S REQUEST:\n${request}\n\nWHAT THE AGENT DID (calls, code and real outputs):\n${work || "(nothing)"}\n\nTHE AGENT'S FINAL ANSWER:\n${clip(answer, 8_000)}`;
}

/** What the agent is told when its work is sent back (a tool_result to its finish call). */
export function refereeFeedback(v: RefereeVerdict, round: number): string {
  return [
    `${REFEREE_HEAD} ${round}/${MAX_REFEREE_ROUNDS}: ${v.score}/100, not accepted yet. Your finish wasn't taken; keep working.`,
    v.parts ? `Parts: ${Object.entries(v.parts).map(([k, n]) => `${k} ${n}/${SCORE_PARTS[k as keyof ScoreParts]}`).join(", ")} (the result needs ${RESULT_PASS}+ and the sum ${REFEREE_PASS}+).` : "",
    v.standard ? `Standard for this task: ${v.standard}` : "",
    v.guide ? `The Referee's worked plan from the standards (follow it):\n${v.guide}` : "",
    v.problems.length ? `Problems:\n${v.problems.map((p) => `- ${p}`).join("\n")}` : "",
    v.next.length ? `Do next:\n${v.next.map((p) => `- ${p}`).join("\n")}` : "",
    "Fix these with real runs (change the cells and run them), then call finish again with the new numbers. If something truly can't be done here, say exactly why in your answer.",
  ].filter(Boolean).join("\n\n");
}

/** The line the user reads about the Referee's grade. */
/** mentor: past REVIEW_ROUNDS, when it leads with a plan ("guiding it through"); before that it only sends back. */
export function refereeLine(v: RefereeVerdict, ended: boolean, mentor = false): string {
  const parts = v.parts ? ` (${Object.entries(v.parts).map(([k, n]) => `${k} ${n}/${SCORE_PARTS[k as keyof ScoreParts]}`).join(" · ")})` : "";
  if (v.verdict === "accept") return `**Referee · ${v.score}/100 · accepted.**${parts}${v.standard ? ` ${v.standard}` : ""}`;
  // Each problem is a sentence of its own: ended with one stop, never ".;".
  const why = v.problems.slice(0, 3).map((p) => p.trim().replace(/[\s.;]+$/, "")).filter(Boolean).join(". ");
  return ended
    ? `**Referee · ${v.score}/100 · still short after ${MAX_REFEREE_ROUNDS} rounds.**${parts}${why ? ` ${why}.` : ""}`
    : `**Referee · ${v.score}/100 · ${mentor ? "guiding it through" : "sent back"}.**${parts}${why ? ` ${why}.` : ""}`;
}

/** What ask_referee reads: the request, the work so far, and the question. */
export function refereeQuestion(request: string, transcript: readonly LiveMessage[], question: string): string {
  return `${refereeDigest(request, transcript, "(not finished yet)", 40_000)}\n\nTHE AGENT ASKS YOU:\n${question}`;
}


/** The standard the Referee found for the task: a card the agent and the Referee both read, and its sources. */
export interface Standards {
  /** The card, in markdown, as it's kept in the experiment's memory. */
  card: string;
  /** The pages it rests on (cited and actually found or opened in the research). */
  sources: string[];
  /** How many web searches and page reads the research made. */
  lookups: number;
}

/** Where the card is kept in the memory note. */
export const STANDARDS_HEAD = "## Standards (Referee research)";
/** The heading before the rename: memory notes written then are still read, and replaced on the next save. */
const OLD_STANDARDS_HEAD = "## Standards (Coach research)";

/** Blog platforms and content farms: a result read there counts only when no primary source was read. */
const WRITE_UPS = /(^|\.)(medium\.com|dev\.to|towardsdatascience\.com|analyticsvidhya\.com|geeksforgeeks\.org|kdnuggets\.com|machinelearningmastery\.com|hashnode\.dev|substack\.com|blogspot\.com|wordpress\.com|quora\.com|reddit\.com|linkedin\.com|datacamp\.com|educative\.io|javatpoint\.com|tutorialspoint\.com|w3schools\.com|simplilearn\.com|builtin\.com|scaler\.com)$/i;
/** Whether the page is a write-up (a blog post, a tutorial farm) rather than a primary source. */
export function isWriteUp(url: string): boolean {
  try {
    return WRITE_UPS.test(new URL(url).hostname.replace(/^www\./, ""));
  } catch {
    return true;
  }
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

const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/g;
const cleanUrl = (u: string) => u.replace(/[.,;:]+$/, "");

/**
 * What the research's turn shows it looked at: the URLs in its search results, opened pages and code
 * runs (not in its own final words), and how many web calls it made.
 */
export function researchTrail(turn: readonly unknown[]): { seen: Set<string>; opened: Set<string>; lookups: number } {
  const seen = new Set<string>();
  const opened = new Set<string>();
  let lookups = 0;
  for (const b of turn as Block[]) {
    if (b?.type === "server_tool_use" && (b.name === "web_search" || b.name === "web_fetch")) lookups++;
    if (b?.type === "server_tool_use" && b.name !== "web_search" && b.name !== "web_fetch" && /web_(search|fetch)/.test(JSON.stringify(b.input ?? {}))) lookups++;
    if (typeof b?.type === "string" && b.type.endsWith("_tool_result")) for (const u of JSON.stringify(b.content ?? "").match(URL_RE) ?? []) seen.add(cleanUrl(u));
    // A page it read in full (web_fetch), not only a search snippet.
    const page = b?.type === "web_fetch_tool_result" ? (b.content as Block | undefined)?.url : undefined;
    if (typeof page === "string") opened.add(cleanUrl(page));
  }
  return { seen, opened, lookups };
}

/** The research's reply as a card, keeping only sources it actually found; null when it found none. */
export function readStandards(content: string, turn: readonly unknown[]): Standards | null {
  const j = lastJson(content ?? "", "target");
  if (!j) return null;
  const { opened, lookups } = researchTrail(turn);
  // A cited page counts only when the research opened and read it (web_fetch): a search snippet or a
  // guessed URL doesn't. Matched without the scheme, "www.", the query string or a trailing slash.
  const key = (u: string) => u.replace(/[?#].*$/, "").replace(/\/$/, "").replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();
  const found = new Set([...opened].map(key));
  const real = (u: unknown) => typeof u === "string" && /^https?:\/\//.test(u.trim()) && found.has(key(cleanUrl(u.trim())));
  const list = (v: unknown, n = 6) => (Array.isArray(v) ? v.map((x) => String(x).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, n) : []);
  const read = Array.isArray(j.benchmarks)
    ? (j.benchmarks as Record<string, unknown>[]).filter((b) => b && real(b.source)).map((b) => ({ result: String(b.result ?? "").replace(/\s+/g, " ").trim(), source: cleanUrl(String(b.source).trim()) }))
    : [];
  // Primary sources first; a blog or content-farm result only when nothing better was read.
  const primary = read.filter((m) => !isWriteUp(m.source));
  const marks = (primary.length ? primary : read).slice(0, 8);
  if (!marks.length) return null;
  const target = String(j.target ?? "").replace(/\s+/g, " ").trim();
  const card = [
    STANDARDS_HEAD,
    `Researched ${new Date().toISOString().slice(0, 10)} by the Referee (${lookups} web lookups). Edit or correct it: the agent aims at it and the Referee grades against it.`,
    j.task ? `- Task: ${String(j.task).replace(/\s+/g, " ").trim()}` : "",
    target ? `- Target here: ${target}` : "",
    // A link that reads as the site and page, with the full URL kept in it (sources and the agent read it).
    ...marks.map((m) => `- Known result: ${m.result} ([${sourceLabel(m.source)}](${m.source}))`),
    ...list(j.methods).map((m) => `- Best methods: ${m}`),
    ...list(j.practice).map((m) => `- Practice: ${m}`),
    ...list(j.pitfalls).map((m) => `- Pitfall: ${m}`),
  ].filter(Boolean).join("\n");
  return { card, sources: [...new Set(marks.map((m) => m.source))], lookups };
}

/** The standards card in a memory note's text, or null. */
/** Where the standards section starts, under its heading now or the one before the rename. */
function headAt(body: string): [number, string] {
  const at = body.indexOf(STANDARDS_HEAD);
  return at >= 0 ? [at, STANDARDS_HEAD] : [body.indexOf(OLD_STANDARDS_HEAD), OLD_STANDARDS_HEAD];
}
export function standardsIn(memory: string | null): string | null {
  const body = memory ?? "";
  const [at, head] = headAt(body);
  if (at < 0) return null;
  const end = body.indexOf("\n## ", at + head.length);
  const card = (end < 0 ? body.slice(at) : body.slice(at, end)).trim();
  return card.split("\n").length > 2 ? card : null;
}

/** The memory note's text with the card put in (replacing an older one). */
export function withStandards(memory: string | null, card: string, intro: string): string {
  const body = memory?.trim() ? memory : intro;
  const [at, head] = headAt(body);
  if (at < 0) return `${body.trimEnd()}\n\n${card}\n`;
  const end = body.indexOf("\n## ", at + head.length);
  return `${body.slice(0, at)}${card}\n${end < 0 ? "" : body.slice(end)}`;
}

/** What the research reads: the request and the work so far (it looks for the task's standard). */
export function researchQuestion(request: string, transcript: readonly LiveMessage[]): string {
  return `${refereeDigest(request, transcript, "(not finished yet)", 20_000)}\n\nFind the world's standard for this task now.`;
}

/** The last JSON object in the text that has the key. */
function lastJson(content: string, key: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null;
  for (let start = content.indexOf("{"); start >= 0; start = content.indexOf("{", start + 1)) {
    const end = objectEnd(content, start);
    if (end < 0) continue;
    try {
      const j = JSON.parse(content.slice(start, end + 1)) as unknown;
      if (j && typeof j === "object" && !Array.isArray(j) && key in j) {
        found = j as Record<string, unknown>;
        start = end;
      }
    } catch {
      // not JSON: the next "{" may start it
    }
  }
  return found;
}

/** Where the object starting at `start` closes (strings skipped), or -1. */
function objectEnd(content: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < content.length; i++) {
    const c = content[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}


// What the user reads about the Referee comes as plain lines in the Assistant's message (any app shows
// them), in a fixed form the web app reads back to draw them as cards: refereeLine, researchLine.

/** The line the user reads about the research (the route sends it; researchView reads it back). */
export function researchLine(r: { lookups: number; kept: boolean; target: string; sources: readonly string[] }): string {
  return `**The Referee researched the standard** (${r.lookups} web lookup${r.lookups === 1 ? "" : "s"}${r.kept ? ', kept in "Assistant memory"' : ""}).${r.target ? ` Target: ${r.target}` : ""}${r.sources.length ? ` Sources: ${r.sources.slice(0, 5).join(", ")}` : ""}`;
}

export type RefereeView =
  | { kind: "research"; lookups: number; kept: boolean; target: string; sources: string[] }
  | { kind: "grade"; score: number; state: "accepted" | "sent back" | "guiding" | "short"; parts: { name: string; got: number; most: number }[]; text: string }
  | { kind: "note"; text: string };

/** One paragraph of the message as a Referee line, or null when it's anything else. */
export function refereeView(paragraph: string): RefereeView | null {
  const p = paragraph.trim();
  const r = /^\*\*The (?:Referee|Coach) researched the standard\*\* \((\d+) web lookups?(, kept in "Assistant memory")?\)\.(?: Target: ([\s\S]*?))?(?: Sources: (\S[\s\S]*))?$/.exec(p);
  if (r) return { kind: "research", lookups: Number(r[1]), kept: !!r[2], target: (r[3] ?? "").trim(), sources: (r[4] ?? "").split(/,\s+/).map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u)) };
  const g = /^\*\*(?:Referee|Coach) · (\d{1,3})\/100 · (accepted|sent back|guiding it through|coaching it through|still short after \d+ rounds)\.\*\*(?: \(([^)]*)\))?\s*([\s\S]*)$/.exec(p);
  if (g) {
    const parts = (g[3] ?? "")
      .split(" · ")
      .map((x) => /^(\w+) (\d+)\/(\d+)$/.exec(x.trim()))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ name: m[1]!, got: Number(m[2]), most: Number(m[3]) }));
    const state = g[2] === "accepted" ? "accepted" : g[2] === "sent back" ? "sent back" : g[2] === "guiding it through" || g[2] === "coaching it through" ? "guiding" : "short";
    return { kind: "grade", score: Number(g[1]), state, parts, text: (g[4] ?? "").trim() };
  }
  const n = /^\*\*(?:Referee|Coach) · ([^*]+)\*\*\s*([\s\S]*)$/.exec(p);
  if (n) return { kind: "note", text: `${n[1]!.trim()} ${n[2] ?? ""}`.trim() };
  return null;
}

/** The message in pieces: Markdown between the Referee's lines, and the lines themselves read. */
export function withRefereeViews(text: string): ({ kind: "markdown"; text: string } | RefereeView)[] {
  const out: ({ kind: "markdown"; text: string } | RefereeView)[] = [];
  let md: string[] = [];
  const flush = () => {
    if (md.length) out.push({ kind: "markdown", text: md.join("\n\n") });
    md = [];
  };
  for (const para of text.split(/\n{2,}/)) {
    const v = /^\s*\*\*(Referee · |Coach · |The (?:Referee|Coach) researched)/.test(para) ? refereeView(para) : null;
    if (v) {
      flush();
      out.push(v);
    } else md.push(para);
  }
  flush();
  return out;
}

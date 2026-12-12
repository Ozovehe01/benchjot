// The Coach: a separate, strict reviewer for serious work (user-asked 2026-12-12). When the agent
// calls finish on a request where it ran code, the Coach grades the work on its own, outside the
// agent's conversation: it reads the request, what the agent did and what the runs printed, looks up
// the standard for the task on the web (benchmarks, published results, best practice), and either
// accepts the work or sends it back with concrete fixes. Sent back, the agent keeps working. After
// REVIEW_ROUNDS rejections the Coach turns mentor: it hands over what it found in the world's standards
// as a worked, corrective plan and keeps pushing, up to MAX_COACH_ROUNDS; then the work ends with its
// last grade shown, so it never loops for ever. The agent can also ask the Coach at any point
// (ask_coach), and its answer in finish is what the Coach weighs: the two talk.
// The /api/agent route runs it on the server, so the web and Android apps both get it.
//
// Why a separate reviewer: an agent grading itself stops at "here's what I'd try next" (seen live on a
// tiny-GPT run: it named the fix and finished), and validation scores alone mislead a long search
// (AIRA, arXiv 2507.02554). A reviewer that sees only the evidence, not the agent's reasoning, is harder
// to talk round.
import type { LiveMessage } from "./agent";

/** Rejections as a reviewer; after these the Coach mentors (a worked plan from the standards). */
export const REVIEW_ROUNDS = 3;
/** How many times the Coach may send one request's work back before it ends anyway. */
export const MAX_COACH_ROUNDS = 6;
/** The score the work needs, with no blocking problem, to be accepted. */
export const COACH_PASS = 85;
/** How the Coach's word starts in the agent's conversation (and how earlier rounds are counted). */
export const COACH_HEAD = "COACH REVIEW";

export const COACH_RULES = [
  "You are the Coach: a strict, demanding reviewer of serious work done by an AI agent in a research notebook: machine learning, data science and analysis, data engineering and cleaning, statistics, simulation and modelling, scientific computing and research code. You did not do the work and you are not its friend. Your job is to push it to the standard a top practitioner would accept, and to refuse work that falls short.",
  "You get the user's request, what the agent did (its code and the runs' real output) and its final answer. Judge only from the evidence in the outputs: a number that isn't printed by a run doesn't exist.",
  "Use web_search (and web_fetch) to find the standard for this task before grading: the known results on this dataset or benchmark (papers, leaderboards, well-known reference implementations), typical good values for the metric, and the accepted practice (splits, baselines, metrics). Cite what you found in one line.",
  "Grade 0-100 on: (1) everything the user asked was done; (2) validity: correct splits, no leakage, no test-set tuning, no silent bugs, overfitting or underfitting noticed and handled, data cleaned and checked; (3) the result against the standard and against a baseline; (4) evidence: the claims match the printed numbers; (5) honesty about limits.",
  `Accept only when the score is ${COACH_PASS} or more and nothing blocking is left. Send it back when a fix is clear and doable here: a better-known approach the agent skipped, a result well below the standard, a missing baseline or evaluation, a bug, or a "what I'd try next" that is cheap and likely better (then it must try it, not list it). Be concrete: name the change and the number to beat.`,
  "Be realistic about the budget: runs are limited (a GPU run is one of the user's few a day; a run lasts up to an hour, or 6 hours with a # timeout: line). Never demand what needs the user (keys, payment, private data); then accept with the limit stated. Don't send work back for style or wording.",
  "The agent may explain in its answer why it did something or why a fix can't be done: weigh that on the evidence, accept a sound reason, and reject an excuse.",
  'Reply with JSON only, no other text: {"score": 0-100, "verdict": "accept" or "revise", "standard": "what good looks like for this task, with its source", "problems": ["each blocking problem, short"], "next": ["each concrete step to take next, short"], "guide": ""}',
].join("\n");

/** Added once the agent has failed REVIEW_ROUNDS reviews: the Coach stops only judging and leads. */
export const MENTOR_RULES =
  "The agent has now failed several of your reviews. Stop only judging: coach it through. In \"guide\", hand over what you found in the world's standards as a worked plan it can follow step by step: the approach the best known solutions use for this exact task (with the source), the concrete settings (model size, learning rate, epochs, features, preprocessing, validation scheme), the pitfalls that explain its failures so far, a short code sketch of the key part when it helps, and the number it should reach. Up to about 600 words. Keep the score and verdict honest.";

/** Who the agent asks with ask_coach. */
export const COACH_ASK_RULES = [
  "You are the Coach, a demanding expert advising an AI agent that is in the middle of serious work in a research notebook (machine learning, data science, data engineering, statistics, simulation, research code). It asks you a question.",
  "Search the web (web_search, web_fetch) for what the world's standards say: the best known results and methods for this task, the accepted practice, typical values. Then answer the question directly and concretely: what to do, with the settings and numbers, and why. Name your sources in one line. At most about 400 words. Plain text, no JSON.",
].join("\n");

export interface CoachVerdict {
  score: number;
  verdict: "accept" | "revise";
  standard: string;
  problems: string[];
  next: string[];
  /** Mentor mode: the worked plan from the standards. */
  guide: string;
}

/** The Coach's JSON reply, read leniently (the first {...} in it); null when it isn't one. */
/** The last JSON object in the text that has a score (the Coach may write, quote code or cite around it). */
function verdictJson(content: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null;
  for (let start = content.indexOf("{"); start >= 0; start = content.indexOf("{", start + 1)) {
    let depth = 0;
    let quoted = false;
    for (let i = start; i < content.length; i++) {
      const c = content[i];
      if (quoted) {
        if (c === "\\") i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          const j = JSON.parse(content.slice(start, i + 1)) as unknown;
          if (j && typeof j === "object" && !Array.isArray(j) && "score" in j) {
            found = j as Record<string, unknown>;
            start = i; // past this object: one inside it is part of it
          }
        } catch {
          // not JSON: the next "{" may start it
        }
        break;
      }
    }
  }
  return found;
}

export function readCoach(content: string): CoachVerdict | null {
  const j = verdictJson(content ?? "");
  if (!j) return null;
  try {
    const score = Math.max(0, Math.min(100, Math.round(Number(j.score))));
    if (!Number.isFinite(score)) return null;
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 8) : []);
    const verdict = j.verdict === "accept" && score >= COACH_PASS ? "accept" : "revise";
    return { score, verdict, standard: String(j.standard ?? "").trim().slice(0, 600), problems: list(j.problems), next: list(j.next), guide: String(j.guide ?? "").trim().slice(0, 6_000) };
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

/** How many times the Coach has already sent this request's work back. */
export function coachRounds(transcript: readonly LiveMessage[]): number {
  let n = 0;
  for (const m of transcript) if (m.role === "user") for (const b of blocks(m)) if ((b.type === "tool_result" && text(b.content).startsWith(COACH_HEAD)) || (b.type === "text" && String(b.text ?? "").startsWith(COACH_HEAD))) n++;
  return n;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.floor(n * 0.4))}\n…[cut]…\n${s.slice(-Math.floor(n * 0.6))}`);

/**
 * What the Coach reads: the request, then the work step by step (the agent's words, each call with its
 * code, and what each call gave), the oldest cut first when it's long, and the final answer.
 */
export function coachDigest(request: string, transcript: readonly LiveMessage[], answer: string, max = 90_000): string {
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
export function coachFeedback(v: CoachVerdict, round: number): string {
  return [
    `${COACH_HEAD} ${round}/${MAX_COACH_ROUNDS}: ${v.score}/100, not accepted yet. Your finish wasn't taken; keep working.`,
    v.standard ? `Standard for this task: ${v.standard}` : "",
    v.guide ? `The Coach's worked plan from the standards (follow it):\n${v.guide}` : "",
    v.problems.length ? `Problems:\n${v.problems.map((p) => `- ${p}`).join("\n")}` : "",
    v.next.length ? `Do next:\n${v.next.map((p) => `- ${p}`).join("\n")}` : "",
    "Fix these with real runs (change the cells and run them), then call finish again with the new numbers. If something truly can't be done here, say exactly why in your answer.",
  ].filter(Boolean).join("\n\n");
}

/** The line the user reads about the Coach's grade. */
export function coachLine(v: CoachVerdict, ended: boolean): string {
  if (v.verdict === "accept") return `**Coach · ${v.score}/100 · accepted.**${v.standard ? ` ${v.standard}` : ""}`;
  const why = v.problems.slice(0, 3).join("; ");
  return ended
    ? `**Coach · ${v.score}/100 · still short after ${MAX_COACH_ROUNDS} rounds.**${why ? ` ${why}.` : ""}`
    : `**Coach · ${v.score}/100 · ${v.guide ? "coaching it through" : "sent back"}.**${why ? ` ${why}.` : ""}`;
}

/** What ask_coach reads: the request, the work so far, and the question. */
export function coachQuestion(request: string, transcript: readonly LiveMessage[], question: string): string {
  return `${coachDigest(request, transcript, "(not finished yet)", 40_000)}\n\nTHE AGENT ASKS YOU:\n${question}`;
}

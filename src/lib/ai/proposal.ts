// Asking before building. New work that takes several steps (the agent sets a plan for it) isn't
// started on the user's first word: the first step of such a request comes back as a proposal, with
// nothing in the note changed, and the work starts only when the user answers it ("go", or their
// changes). The /api/agent route enforces it on the server, so the web and Android apps both get it.
import type { AgentReply } from "./agent";
import type { AssistantHistory } from "./assistant";

/** How a proposal starts: the next request, which answers it, is the go-ahead. Kept at the start, so a cut history still shows it. */
export const PROPOSAL_HEAD = "**Proposal.** Nothing in the note has changed yet.";
/** How a proposal ends. */
export const PROPOSAL_ASK = "Say **go** to start, or tell me what to change.";

/** Said back to the model for each call of its first step when it planned work the user hasn't agreed to. */
export const NOT_YET =
  "Not run: this is new work, and the user hasn't agreed to it yet. Nothing in the note was changed. Call no tool except finish. Write your proposal for the user as their research partner: what you understand the goal to be; your plan as short numbered steps (what you'd build, which data, the method and the baseline to compare with, how you'd tell whether it worked, and whether it needs the server or a GPU); one assumption that looks weak, or a simpler way to test the idea; and the two or three questions whose answers change the design. Then call finish with it.";

/** Whether this request answers a proposal: the last turn of the conversation was one. */
export function answersProposal(history: AssistantHistory): boolean {
  const last = history.turns.at(-1);
  if (!last || last.answer.kind !== "prose") return false;
  // The flag the app keeps with the turn; apps from before it are read by the proposal's opening words.
  return last.answer.proposal ?? last.answer.text.includes(PROPOSAL_HEAD);
}

/** Whether the first step of a request starts multi-step work: it set a plan. */
export const startsWork = (reply: Pick<AgentReply, "plan">) => !!reply.plan?.length;

/**
 * The proposal the user reads: what the model wrote (its plan as a list when it didn't write one),
 * between the head and the ask. No calls, no plan to tick: the request ends here.
 */
export function proposalReply(text: string, plan: readonly string[] | undefined): AgentReply {
  const body = text.trim() || (plan?.length ? `Here's how I'd do it:\n\n${plan.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "");
  return { message: [PROPOSAL_HEAD, body, PROPOSAL_ASK].filter(Boolean).join("\n\n"), calls: [], done: true, finished: true, proposal: true };
}

/** The calls that change the note or the user's library: made on a first step only for a specific instruction. */
const CHANGES = new Set(["add_cell", "edit_cell", "run_cell", "delete_cell", "write_note", "replace_note", "save_data"]);
export const changesNote = (reply: Pick<AgentReply, "calls">) => reply.calls.some((c) => CHANGES.has(c.tool));

/**
 * The check made when a first step would change the note without a plan: a separate, short ask
 * whether the request was a specific instruction (done now) or new work (proposed first). The
 * Assistant itself leans towards acting, so it doesn't decide this alone.
 */
export const KIND_RULES =
  "A user of a research notebook wrote this to its AI assistant. Decide whether the assistant should do it now, or first propose a plan and ask questions. DO: a specific, bounded instruction whose result is clear: run, fix, edit or delete a named cell; plot or print something named; rename; add a cell that does one stated thing; explain; a short follow-up to something already agreed. PROPOSE: new or open-ended work: build, prototype or design something; start or extend an experiment; try a method; an analysis, model or simulation whose design isn't fully stated; anything that needs choices about data, method or how to judge the result. When unsure, PROPOSE. Reply with one word: DO or PROPOSE.";

/** The check's answer: true when the request should be proposed first (anything but a clear DO). */
export const readKind = (content: string) => ({ propose: !/^\W*DO\b/i.test(content.trim()) });

/**
 * Replacing the user's own note text needs their say-so: a replace_note is made only when the request
 * asks for a change to the note's text (a short, separate check, like KIND_RULES); otherwise it's held
 * and the agent asks.
 */
export const TEXT_RULES =
  "A user of a research notebook wrote this to its AI assistant. Does the message ask the assistant to change, rewrite, shorten, correct, move or remove text that is already in the note (its prose, not its code cells)? Reply with one word: YES or NO.";

/** The text check's answer: true only for a clear YES. */
export const readTextAsk = (content: string) => ({ yes: /^\W*YES\b/i.test(content.trim()) });

/** Told to the agent for a replace_note the request didn't ask for: nothing changed. */
export const HELD_TEXT =
  "Your replace_note wasn't made: it changes text the user wrote, and they didn't ask for that. Nothing in the note changed. If it should change, say what and why in your answer (call finish) and ask; to add text, use write_note.";

/**
 * The reply without its replace_note calls (and their ids, so each remaining call keeps its own
 * result), with HELD_TEXT said back; null when it has none.
 */
export function withoutReplaceNote<R extends Pick<AgentReply, "calls" | "ids" | "problems">>(reply: R): R | null {
  const keep = reply.calls.map((c) => c.tool !== "replace_note");
  if (keep.every(Boolean)) return null;
  return {
    ...reply,
    calls: reply.calls.filter((_, i) => keep[i]),
    ...(reply.ids ? { ids: reply.ids.filter((_, i) => keep[i]) } : {}),
    problems: [...(reply.problems ?? []), HELD_TEXT],
  };
}

/**
 * Whether the request itself is the go-ahead ("go ahead", "no need to ask", "just do it", "on your own"):
 * then the work starts at once, as it would after answering a proposal. The user said so; asking again would only stall it.
 */
export const goAhead = (request: string) =>
  /\b(go ahead|go for it|no need to ask|(don'?t|do not|without) (ask|asking|check|checking)|just do it|do it (now|all)|start (now|right away)|proceed|on (your|its) own|by yourself|autonomously|without (me|my help|assistance))\b/i.test(request);

/** Whether the user agreed to GPU use for this request: they answered a proposal (which says whether it needs one) or asked for a GPU. */
export const gpuAgreed = (request: string, answered: boolean) => answered || /\bgpus?\b/i.test(request);

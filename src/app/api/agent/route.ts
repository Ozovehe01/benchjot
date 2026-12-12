// POST /api/agent — one step of the agent (everything sent in the Assistant comes here). Claude
// (lib/server/llm.ts) answers with the tool calls to make next (lib/ai/agent.ts); the browser makes
// them on the note (it owns the cells and runs the code) and sends the next step. Nothing here reads
// or writes the note. Same models and allowance as Fix and the seer.
//
// The live conversation (input.live): the first step is built from the request, the history and the
// note; every later step adds to the end of what the browser sends back (Claude's own turns, kept
// unchanged, and a tool_result for each of its calls), so Claude keeps its reasoning from step to
// step and reads all but the newest part from the prompt cache. Old apps send `steps` instead: the
// request is rebuilt from them each time.
import { NextResponse } from "next/server";
import { AGENT_TOOLS, agentMessages, agentRequest, agentRules, cutNativeReply, liveAnswer, parseAgentReply, readNativeReply, salvageAgentReply, type LiveMessage } from "@/lib/ai/agent";
import { AGENT_STYLE, ASSISTANT_LONG } from "@/config/app";
import { CHECK, askModel, modelFrom, toClaude, type ClaudeChat } from "@/lib/server/llm";
import { readBody, requireSession, type Session } from "@/lib/server/session";
import { KIND_RULES, NOT_YET, TEXT_RULES, answersProposal, changesNote, goAhead, gpuAgreed, proposalReply, readKind, readTextAsk, startsWork, withoutReplaceNote } from "@/lib/ai/proposal";
import type { AgentReply } from "@/lib/ai/agent";
import { REFEREE_ASK_RULES, REFEREE_RULES, MAX_REFEREE_ROUNDS, MENTOR_RULES, RESEARCH_RULES, REVIEW_ROUNDS, refereeDigest, refereeFeedback, refereeLine, refereeQuestion, refereeRounds, isSerious, readReferee, readStandards, researchLine, researchQuestion, standardsIn, type RefereeVerdict, type Standards } from "@/lib/ai/referee";
import { memorySection } from "@/lib/ai/memory";
import { agentStatus } from "@/lib/server/agent-status";
import { readMemory, saveStandards, updateMemory } from "@/lib/server/memory";

/** The calls the server answers itself, in the same step: the app never sees them. */
// ask_coach: the same tool before its rename (2026-12-12), still sent by apps not yet reloaded.
const SERVER_TOOLS = new Set(["ask_referee", "ask_coach", "update_memory"]);
import type { z } from "zod";

type AgentInput = z.infer<typeof agentRequest>;

export const runtime = "nodejs";
export const maxDuration = 300; // a long answer comes in batches (ASSISTANT_LONG)

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const input = await readBody(request, (v) => agentRequest.safeParse(v));
  if (input instanceof NextResponse) return input;
  const answered = answersProposal(input.history);
  const first = input.live ? !input.transcript?.length : !input.steps.length;
  const res = await step(request, session, input);
  // What the server adds to every answered step: replace_note held unless asked for, and on a
  // request's first step whether the user agreed to GPU use (the app sends it with the runs it starts).
  const reply = await replyOf(res);
  if (!reply) return res;
  let out: AgentReply & { turns?: unknown[]; gpuOk?: boolean } = reply;
  const held = withoutReplaceNote(reply);
  if (held) {
    const check = await replyOf(await askModel(session, "haiku", "agent", [{ role: "system", content: TEXT_RULES }, { role: "user", content: input.request }], readTextAsk, CHECK));
    if (!(check as { yes?: boolean } | null)?.yes) out = held;
  }
  if (first) out = { ...out, gpuOk: gpuAgreed(input.request, answered) };
  return out === reply ? res : NextResponse.json(out);
}

/** One step: Claude's answer, or the proposal for new work the user hasn't agreed to. */
async function step(request: Request, session: Session, input: AgentInput): Promise<Response> {
  const read = (content: string) => parseAgentReply(input.language, content);
  /** Whether a first step starts new work: it planned several steps, or it changes the note and the check says the request wasn't a specific instruction. */
  const isNewWork = async (reply: AgentReply) => {
    if (startsWork(reply)) return true;
    if (!changesNote(reply)) return false;
    const last = input.history.turns.at(-1);
    const before = last ? `Their previous message: ${last.request}\n\n` : "";
    const kind = await replyOf(await askModel(session, "haiku", "agent", [{ role: "system", content: KIND_RULES }, { role: "user", content: `${before}Their message now: ${input.request}` }], readKind, CHECK));
    const propose = (kind as { propose?: boolean } | null)?.propose;
    // Counted in the logs: how often the check can't answer (each such request is proposed).
    if (propose === undefined) console.warn("proposal check failed; proposing");
    return propose ?? true;
  };
  // The first step of a request that doesn't answer a proposal: multi-step work is proposed first (proposal.ts).
  const ask = !answersProposal(input.history) && !goAhead(input.request) && (input.live ? !input.transcript?.length : !input.steps.length);
  if (!input.live) {
    // Native tool calling: the model acts through the tools (AGENT_TOOLS), never JSON in its text.
    const first = await askModel(session, modelFrom(request), "agent", agentMessages(input), read, AGENT_STYLE, { ...ASSISTANT_LONG, salvage: salvageAgentReply }, {
      tools: AGENT_TOOLS,
      read: (content, calls) => readNativeReply(input.language, content, calls),
      cut: cutNativeReply,
    });
    if (!ask) return first;
    const reply = await replyOf(first);
    // Older apps: what it wrote becomes the proposal (its calls aren't made).
    return reply && (await isNewWork(reply)) ? NextResponse.json(proposalReply(reply.message, reply.plan)) : first;
  }
  const before = input.transcript ?? [];
  const added: LiveMessage[] = [];
  if (!before.length) added.push(...(toClaude(agentMessages({ ...input, steps: [] })).messages as unknown as LiveMessage[]));
  else {
    const answer = liveAnswer(before.at(-1), input.results ?? [], input.notes ?? []);
    if (answer) added.push(answer);
  }
  const t0 = Date.now();
  // This experiment's memory (lib/ai/memory.ts), read on every step so an edit shows at once. It holds
  // the Referee's standards card once researched: the agent aims at it, the Referee grades against it.
  const memory = await readMemory(session, input.noteId);
  // Whether this request may use a GPU, said up front: runs it made without knowing were refused
  // ("the user hasn't agreed to GPU use") and cost a step each. Fixed for the request, so the
  // system prompt stays the same from step to step (and cached).
  const gpu = gpuAgreed(input.request, answersProposal(input.history))
    ? "GPU for this request: the user agreed. Use one where it helps (it counts against the day's GPU runs)."
    : "GPU for this request: not agreed. Write the server code for the CPU (# gpu: none); if the work truly needs a GPU, call finish and ask, saying why and roughly how long.";
  const system = `${agentRules(input.language)}\n\n${gpu}\n\n${memorySection(memory)}`;
  let standards = standardsIn(memory);
  let researched = false;
  const elapsed = () => Date.now() - t0;
  const ask1 = (messages: LiveMessage[], kept: LiveMessage[]) =>
    askModel(session, modelFrom(request), "agent", { system, messages } as unknown as ClaudeChat, read, AGENT_STYLE, undefined, {
      tools: AGENT_TOOLS,
      read: (content, calls, turn) => ({ ...readNativeReply(input.language, content, calls), turns: [...kept, { role: "assistant", content: turn }] }),
      // Cut off: its unfinished turn isn't kept (its calls were never whole); what was asked is.
      cut: (content) => ({ ...cutNativeReply(content), turns: kept }),
    });
  // Where it stands, at each step: the step, and the AI requests and GPU runs left today.
  const status = await agentStatus(session, before.filter((m) => m.role === "assistant").length + 1);
  const last = added.at(-1);
  // The first step's messages come from toClaude, whose content may be plain text.
  if (last?.role === "user") {
    const content: unknown = last.content;
    last.content = Array.isArray(content) ? [...content, { type: "text", text: status }] : ([{ type: "text", text: `${String(content)}\n\n${status}` }] as typeof last.content);
  }
  const first = await ask1([...before, ...added], added);
  // After each answer, before it goes back to the app: the calls the server answers itself (ask_referee,
  // update_memory) are made here and Claude goes on; and serious work (it ran code or planned) isn't
  // finished until the Referee accepts it (lib/ai/referee.ts). Within the step's time (maxDuration).
  // The Referee's research: the world's standard for the task, from pages it found and opened (Opus,
  // web search and fetch). Once per experiment: kept in its memory, where the user can correct it.
  const research = async (all: LiveMessage[], shown: string[]): Promise<void> => {
    researched = true;
    const found = (await replyOf(
      await askModel(session, "sonnet", "agent", { system: RESEARCH_RULES, messages: [{ role: "user", content: researchQuestion(input.request, all) }] } as unknown as ClaudeChat, () => null, RESEARCH_STYLE, undefined, {
        tools: [],
        read: (content, _calls, turn) => readStandards(content, turn),
        cut: () => null,
      }),
    )) as unknown as Standards | null;
    if (!found) {
      console.warn("referee research: no sourced standard");
      return;
    }
    standards = found.card;
    const kept = await saveStandards(session, input.noteId, found.card);
    const target = /^- Target here: (.*)$/m.exec(found.card)?.[1] ?? "";
    shown.push(researchLine({ lookups: found.lookups, kept, target, sources: found.sources }));
  };
  const refereed = async (res: Response): Promise<Response> => {
    let asked = added;
    let current = res;
    const shown: string[] = [];
    let round = refereeRounds(before);
    for (let hop = 0; hop < 10; hop++) {
      const reply = await replyOf(current);
      const turn = reply?.turns?.at(-1) as LiveMessage | undefined;
      const uses = turn?.role === "assistant" ? turn.content.filter((b) => b.type === "tool_use" && typeof b.id === "string") : [];
      const done = () => (shown.length && reply ? NextResponse.json({ ...reply, message: [...shown, reply.message].filter(Boolean).join("\n\n") }) : current);
      if (!reply || !turn) return done();
      const late = Date.now() - t0 > 170_000;
      const all = [...before, ...asked, turn];
      // It's ending: finish (with its to-do list ticked off in the same turn, or not), or an answer with no calls.
      const ends = !reply.calls.length && uses.every((b) => b.name === "finish" || b.name === "set_plan") && (reply.finished || !uses.length);
      let results: { id: string; text: string }[] | null = null;
      if (uses.some((b) => SERVER_TOOLS.has(String(b.name))) && !late) {
        results = [];
        for (const b of uses) {
          const args = (b.input ?? {}) as Record<string, unknown>;
          if (b.name === "update_memory") {
            const said = await updateMemory(session, input.noteId, String(args.add ?? ""), String(args.remove ?? ""));
            results.push({ id: String(b.id), text: said });
            if (/^(Added|Removed)/.test(said)) shown.push(`**Memory updated.** ${String(args.add ?? "").trim() || `Removed: ${String(args.remove ?? "").trim()}`}`);
          } else if (b.name === "ask_referee" || b.name === "ask_coach") {
            const q = String(args.question ?? "").trim();
            const a = await replyOf(
              await askModel(session, "sonnet", "agent", { system: REFEREE_ASK_RULES, messages: [{ role: "user", content: `${refereeQuestion(input.request, all, q)}${standards ? `\n\nTHE STANDARD YOU RESEARCHED EARLIER:\n${standards}` : ""}` }] } as unknown as ClaudeChat, (c) => ({ text: c }), REFEREE_STYLE, undefined, {
                tools: [],
                read: (content) => ({ text: content }),
                cut: (content) => ({ text: content }),
              }),
            );
            const text = (a as unknown as { text?: string } | null)?.text?.trim() || "The Referee couldn't answer this time; go on with your best judgement.";
            results.push({ id: String(b.id), text: `REFEREE ANSWER: ${text}` });
            shown.push(`**Asked the Referee:** ${q}\n\n> ${text.slice(0, 700).replace(/\n+/g, "\n> ")}${text.length > 700 ? "…" : ""}`);
          } else results.push({ id: String(b.id), text: "Not run: ask_referee and update_memory were answered on their own in this step. Make this call again in your next step." });
        }
      } else if (ends && isSerious(all) && !late && round < MAX_REFEREE_ROUNDS) {
        const mentor = round >= REVIEW_ROUNDS;
        // The standard first, when it isn't known yet and there's time for the research and the grade.
        if (!standards && !researched && elapsed() < 60_000) await research(all, shown);
        const chat = {
          system: mentor ? `${REFEREE_RULES}\n${MENTOR_RULES}` : REFEREE_RULES,
          messages: [{ role: "user", content: `${refereeDigest(input.request, all, reply.message)}${standards ? `\n\nTHE STANDARD (researched on the web, with its sources):\n${standards}` : "\n\n(No standard researched yet: find it yourself first.)"}` }],
        } as unknown as ClaudeChat;
        // With the standard in hand the grade needs no web (faster, and it can't drift); without it,
        // the Referee searches for itself.
        const review = async () =>
          (await replyOf(
            standards
              ? await askModel(session, "sonnet", "agent", chat, readReferee, REFEREE_STYLE)
              : await askModel(session, "sonnet", "agent", chat, readReferee, REFEREE_STYLE, undefined, { tools: [], read: (content) => readReferee(content), cut: () => null }),
          )) as unknown as RefereeVerdict | null;
        // Once more when the first review can't be read (or failed), if there's time for it.
        const v = (await review()) ?? (elapsed() < 170_000 ? await review() : null);
        if (!v) {
          // Said, not hidden: the work stands, but unreviewed.
          console.warn("referee: no verdict");
          return NextResponse.json({ ...reply, message: [...shown, reply.message, "**Referee · couldn't review this time.** Ask again to have it reviewed."].filter(Boolean).join("\n\n") });
        }
        if (v.verdict === "accept") {
          return NextResponse.json({ ...reply, message: [...shown, reply.message, refereeLine(v, false)].filter(Boolean).join("\n\n") });
        }
        round++;
        const feedback = refereeFeedback(v, round);
        // Every call in the turn is answered: the finish with the review, the to-do list as noted.
        results = uses.length ? uses.map((b) => ({ id: String(b.id), text: b.name === "finish" ? feedback : "Plan noted." })) : [{ id: "", text: feedback }];
        shown.push(refereeLine(v, false, mentor));
      } else if (ends && round >= MAX_REFEREE_ROUNDS && isSerious(all)) {
        return NextResponse.json({ ...reply, message: [...shown, reply.message, `**Referee · still short after ${MAX_REFEREE_ROUNDS} rounds.** The last review's problems are above.`].filter(Boolean).join("\n\n") });
      }
      if (!results && !standards && !researched && input.noteId && !late && elapsed() < 90_000 && isSerious(all) && !ends) {
        // Serious work has started: the Referee researches the standard now, so the agent aims at it
        // from the start (it reads it in its memory from the next step) and the grade can come fast.
        await research(all, shown);
        return done();
      }
      if (!results) return done();
      // Answered here: Claude reads the results and goes on in the same step.
      // An answer with no calls gets the review as the user's next message.
      const answer: LiveMessage = { role: "user", content: results.map((r) => (r.id ? { type: "tool_result", tool_use_id: r.id, content: r.text } : { type: "text", text: r.text })) };
      asked = [...asked, turn, answer];
      if (elapsed() > 200_000) {
        // No time left in this step for the agent's next turn: the app sends the next step, and the
        // agent reads what it was answered (a review, the Referee's word) there.
        return NextResponse.json({ ...reply, calls: [], finished: false, message: [...shown, reply.message].filter(Boolean).join("\n\n"), turns: asked });
      }
      const next = await ask1([...before, ...asked], asked);
      if (!next.ok) return res;
      current = next;
    }
    const last = await replyOf(current);
    return last && shown.length ? NextResponse.json({ ...last, message: [...shown, last.message].filter(Boolean).join("\n\n") }) : current;
  };
  if (!ask) return refereed(first);
  const reply = await replyOf(first);
  if (!reply || !(await isNewWork(reply))) return refereed(first);
  // It planned work the user hasn't agreed to: none of its calls are made, and it writes its proposal instead.
  const turn = reply.turns?.at(-1) as LiveMessage | undefined;
  if (turn?.role !== "assistant") return NextResponse.json(proposalReply(reply.message, reply.plan));
  const calls = turn.content.filter((b) => b.type === "tool_use" && typeof b.id === "string");
  const answer: LiveMessage = { role: "user", content: calls.length ? calls.map((b) => ({ type: "tool_result", tool_use_id: b.id, content: NOT_YET })) : [{ type: "text", text: NOT_YET }] };
  const asked = [...added, turn, answer];
  const second = await replyOf(await ask1([...before, ...asked], asked));
  return NextResponse.json(proposalReply(second?.message || reply.message, reply.plan));
}

/** How the Referee answers: the strongest model, thinking hard, within a step's time. */
const REFEREE_STYLE = { effort: "high", maxTokens: 12_000, timeoutMs: 110_000, heavy: true } as const;
/** How the Referee researches the standard: several searches and pages, so more time and room. */
const RESEARCH_STYLE = { effort: "high", maxTokens: 16_000, timeoutMs: 120_000, heavy: true } as const;

/** The agent's reply in a response, or null when the response is an error (it's sent as it is). */
async function replyOf(response: Response): Promise<(AgentReply & { turns?: unknown[] }) | null> {
  if (!response.ok) return null;
  return (await response.clone().json()) as AgentReply & { turns?: unknown[] };
}

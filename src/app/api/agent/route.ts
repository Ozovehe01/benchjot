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
import { COACH_RULES, MAX_COACH_ROUNDS, coachDigest, coachFeedback, coachLine, coachRounds, isSerious, readCoach, type CoachVerdict } from "@/lib/ai/coach";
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
  const system = agentRules(input.language);
  const ask1 = (messages: LiveMessage[], kept: LiveMessage[]) =>
    askModel(session, modelFrom(request), "agent", { system, messages } as unknown as ClaudeChat, read, AGENT_STYLE, undefined, {
      tools: AGENT_TOOLS,
      read: (content, calls, turn) => ({ ...readNativeReply(input.language, content, calls), turns: [...kept, { role: "assistant", content: turn }] }),
      // Cut off: its unfinished turn isn't kept (its calls were never whole); what was asked is.
      cut: (content) => ({ ...cutNativeReply(content), turns: kept }),
    });
  const first = await ask1([...before, ...added], added);
  // Serious work (it ran code) isn't done until the Coach accepts it (lib/ai/coach.ts).
  const coached = async (res: Response): Promise<Response> => {
    const t0 = Date.now();
    let asked = added;
    let current = res;
    let shown: string[] = [];
    for (let round = coachRounds(before); ; round++) {
      const reply = await replyOf(current);
      const turn = reply?.turns?.at(-1) as LiveMessage | undefined;
      const uses = turn?.role === "assistant" ? turn.content.filter((b) => b.type === "tool_use") : [];
      const finish = uses.length === 1 && uses[0]!.name === "finish" ? uses[0]! : null;
      const done = (r: Response) => (shown.length && reply ? NextResponse.json({ ...reply, message: [...shown, reply.message].filter(Boolean).join("\n\n") }) : r);
      if (!reply?.finished || reply.calls.length || !turn || !finish || typeof finish.id !== "string") return done(current);
      const all = [...before, ...asked, turn];
      // Within the step's time (maxDuration): a review that wouldn't fit is left for the next finish.
      if (!isSerious(all) || Date.now() - t0 > 150_000) return done(current);
      const v = (await replyOf(
        await askModel(session, "sonnet", "agent", { system: COACH_RULES, messages: [{ role: "user", content: coachDigest(input.request, all, reply.message) }] } as unknown as ClaudeChat, readCoach, COACH_STYLE, undefined, {
          tools: [],
          read: (content) => readCoach(content),
          cut: () => null,
        }),
      )) as unknown as CoachVerdict | null;
      if (!v) return done(current); // the Coach couldn't answer: the work stands as it is
      if (v.verdict === "accept" || round >= MAX_COACH_ROUNDS) {
        return NextResponse.json({ ...reply, message: [...shown, reply.message, coachLine(v, round >= MAX_COACH_ROUNDS)].filter(Boolean).join("\n\n") });
      }
      // Sent back: its finish is answered with the Coach's review, and it goes on working.
      const answer: LiveMessage = { role: "user", content: [{ type: "tool_result", tool_use_id: finish.id, content: coachFeedback(v, round + 1) }] };
      asked = [...asked, turn, answer];
      shown = [...shown, coachLine(v, false)];
      current = await ask1([...before, ...asked], asked);
      if (!current.ok) return res;
    }
  };
  if (!ask) return coached(first);
  const reply = await replyOf(first);
  if (!reply || !(await isNewWork(reply))) return coached(first);
  // It planned work the user hasn't agreed to: none of its calls are made, and it writes its proposal instead.
  const turn = reply.turns?.at(-1) as LiveMessage | undefined;
  if (turn?.role !== "assistant") return NextResponse.json(proposalReply(reply.message, reply.plan));
  const calls = turn.content.filter((b) => b.type === "tool_use" && typeof b.id === "string");
  const answer: LiveMessage = { role: "user", content: calls.length ? calls.map((b) => ({ type: "tool_result", tool_use_id: b.id, content: NOT_YET })) : [{ type: "text", text: NOT_YET }] };
  const asked = [...added, turn, answer];
  const second = await replyOf(await ask1([...before, ...asked], asked));
  return NextResponse.json(proposalReply(second?.message || reply.message, reply.plan));
}

/** How the Coach answers: it thinks hard and may search the web, within a step's time. */
const COACH_STYLE = { effort: "high", maxTokens: 8_000, timeoutMs: 110_000 } as const;

/** The agent's reply in a response, or null when the response is an error (it's sent as it is). */
async function replyOf(response: Response): Promise<(AgentReply & { turns?: unknown[] }) | null> {
  if (!response.ok) return null;
  return (await response.clone().json()) as AgentReply & { turns?: unknown[] };
}

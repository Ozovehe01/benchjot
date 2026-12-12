// Asking before building (lib/ai/proposal.ts, enforced in POST /api/agent): the first step of new
// multi-step work comes back as a proposal and none of its calls are made; a clear one-step
// instruction is done; the request that answers a proposal starts the work.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let rpcs: string[] = [];
const db = { rpc: async (name: string) => (rpcs.push(name), { data: name === "ai_claim" ? { wait: 0, why: null, claim: "c1" } : name === "ai_check" ? { wait: 0, why: null } : null, error: null }) };
vi.mock("@/lib/server/session", () => ({
  apiError: (kind: string, status: number) => new Response(JSON.stringify({ code: kind }), { status }),
  jsonError: (status: number, error: string) => new Response(JSON.stringify({ error }), { status }),
  requireSession: async () => ({ db }),
  readBody: async (request: Request, parse: (v: unknown) => { success: boolean; data?: unknown }) => parse(await request.json()).data,
}));
import { POST } from "@/app/api/agent/route";
import { PROPOSAL_ASK, PROPOSAL_HEAD } from "@/lib/ai/proposal";

const realFetch = globalThis.fetch;
const message = (content: unknown[]) =>
  new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "m", content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });

let bodies: { messages: { role: string; content: unknown }[] }[] = [];
function replies(...turns: unknown[][]) {
  let i = 0;
  globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init!.body)));
    return message(turns[Math.min(i++, turns.length - 1)]!);
  }) as typeof fetch;
}
const post = (request: string, history = { summary: "", turns: [] as unknown[] }) =>
  POST(new Request("https://x/api/agent", { method: "POST", body: JSON.stringify({ request, language: "python", title: "T", note: "", steps: [], history, live: true, transcript: [] }) }));

const PLANS = [
  { type: "text", text: "I'll build it." },
  { type: "tool_use", id: "toolu_p", name: "set_plan", input: { steps: ["Find data", "Build model"], done: 0 } },
  { type: "tool_use", id: "toolu_a", name: "run_cell", input: { cell: 1 } },
];
const PROPOSES = [{ type: "tool_use", id: "toolu_f", name: "finish", input: { answer: "Goal: X.\n\n1. Find data\n2. Build model\n\nWhich robot?" } }];

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  bodies = [];
  rpcs = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("the Assistant asks before it builds", () => {
  it("new multi-step work comes back as a proposal: no calls, the model's proposal between the head and the ask", async () => {
    replies(PLANS, PROPOSES);
    const reply = await (await post("Let's build a real data backed prototype")).json();
    expect(reply.calls).toEqual([]);
    expect(reply.finished).toBe(true);
    expect(reply.plan).toBeUndefined();
    expect(reply.message.startsWith(PROPOSAL_HEAD)).toBe(true);
    expect(reply.message).toContain("Which robot?");
    expect(reply.message.endsWith(PROPOSAL_ASK)).toBe(true);
    // The second ask answered every call of the first with "not run".
    const answer = bodies[1]!.messages.at(-1)!;
    expect(answer.role).toBe("user");
    expect((answer.content as { type: string; tool_use_id: string; content: string }[]).map((b) => [b.type, b.tool_use_id, b.content.startsWith("Not run")])).toEqual([
      ["tool_result", "toolu_p", true],
      ["tool_result", "toolu_a", true],
    ]);
  });

  it("a clear one-step instruction is done straight away, after a short check says it's one", async () => {
    replies([{ type: "tool_use", id: "toolu_r", name: "run_cell", input: { cell: 2 } }], [{ type: "text", text: "DO" }]);
    const reply = await (await post("run cell 2")).json();
    expect(reply.calls).toMatchObject([{ tool: "run_cell", cell: 2 }]);
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[1])).toContain("Their message now: run cell 2");
    // The check isn't one of the user's daily requests: only the step is counted.
    expect(rpcs.filter((n) => n === "ai_spent")).toHaveLength(1);
  });

  it("new work that changes the note without a plan is caught by the check and proposed", async () => {
    replies([{ type: "tool_use", id: "toolu_r", name: "run_cell", input: { cell: 3 } }], [{ type: "text", text: "PROPOSE" }], PROPOSES);
    const reply = await (await post("Let's build a real prototype with an actual dataset")).json();
    expect(reply.calls).toEqual([]);
    expect(reply.message.startsWith(PROPOSAL_HEAD)).toBe(true);
    expect(reply.message).toContain("Which robot?");
  });

  it("a reply that only answers (no change to the note) needs no check", async () => {
    replies([{ type: "tool_use", id: "toolu_f", name: "finish", input: { answer: "Cell 2 prints 4." } }]);
    const reply = await (await post("what does cell 2 show?")).json();
    expect(reply.message).toBe("Cell 2 prints 4.");
    expect(bodies).toHaveLength(1);
  });

  it("the request that answers a proposal starts the work", async () => {
    replies(PLANS);
    const history = { summary: "", turns: [{ task: "ask", request: "Let's build it", answer: { kind: "prose", text: `${PROPOSAL_HEAD}\n\nGoal: X.\n\n${PROPOSAL_ASK}` } }] };
    const reply = await (await post("go", history)).json();
    expect(reply.plan).toEqual(["Find data", "Build model"]);
    expect(reply.calls).toMatchObject([{ tool: "run_cell", cell: 1 }]);
    expect(bodies).toHaveLength(1);
  });

  it("when the second ask fails, the user still gets a proposal, and nothing is made", async () => {
    let i = 0;
    globalThis.fetch = vi.fn(async () => (i++ === 0 ? message(PLANS) : new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "x" } }), { status: 400 }))) as typeof fetch;
    const reply = await (await post("build a prototype")).json();
    expect(reply.calls).toEqual([]);
    expect(reply.message).toContain("I'll build it.");
  });

  it("a proposal carries its flag, and the request that answers it agrees to GPU use", async () => {
    replies(PLANS, PROPOSES);
    const proposed = await (await post("build a prototype")).json();
    expect(proposed.proposal).toBe(true);
    expect(proposed.gpuOk).toBe(false);
    replies(PLANS);
    const history = { summary: "", turns: [{ task: "ask", request: "build it", answer: { kind: "prose", text: "Plan: X", proposal: true } }] };
    const go = await (await post("go", history)).json();
    expect(go.calls).toMatchObject([{ tool: "run_cell" }]);
    expect(go.gpuOk).toBe(true);
  });

  it("asking for a GPU agrees to it; other requests don't", async () => {
    replies([{ type: "tool_use", id: "toolu_f", name: "finish", input: { answer: "ok" } }]);
    expect((await (await post("train it on a GPU")).json()).gpuOk).toBe(true);
    expect((await (await post("what does cell 2 show?")).json()).gpuOk).toBe(false);
  });

  it("replace_note is held unless the request asks to change the note's text", async () => {
    const REPLACES = [{ type: "tool_use", id: "toolu_w", name: "replace_note", input: { find: "old words", replace: "new words" } }, { type: "tool_use", id: "toolu_r", name: "run_cell", input: { cell: 1 } }];
    const history = { summary: "", turns: [{ task: "ask", request: "build it", answer: { kind: "prose", text: "Plan", proposal: true } }] };
    replies(REPLACES, [{ type: "text", text: "NO" }]);
    const held = await (await post("go", history)).json();
    expect(held.calls).toMatchObject([{ tool: "run_cell", cell: 1 }]);
    expect(held.ids).toEqual(["toolu_r"]);
    expect(held.problems.at(-1)).toMatch(/^Your replace_note wasn't made/);
    replies(REPLACES, [{ type: "text", text: "YES" }]);
    const made = await (await post("shorten the intro of my note", history)).json();
    expect(made.calls.map((c: { tool: string }) => c.tool)).toEqual(["replace_note", "run_cell"]);
  });
});

describe("the daily allowance fails closed", () => {
  it("when it can't be checked, nothing is asked", async () => {
    const { askModel, ALLOWANCE_UNCHECKED } = await import("@/lib/server/llm");
    globalThis.fetch = vi.fn() as typeof fetch;
    const broken = { db: { rpc: async () => ({ data: null, error: new Error("db down") }) } };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await askModel(broken as never, "sonnet", "agent", [{ role: "user", content: "hi" }], (c) => c);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe(ALLOWANCE_UNCHECKED);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("a request that is itself the go-ahead", () => {
  it("starts at once when the user says go ahead or not to ask; anything else is proposed first", async () => {
    const { goAhead } = await import("@/lib/ai/proposal");
    for (const r of ["Go ahead, no need to ask. Train a GPT", "Just do it", "train it on your own without my help", "Don't ask, build it", "do it autonomously"]) expect(goAhead(r), r).toBe(true);
    for (const r of ["Train a small GPT on Shakespeare", "Can you build a classifier?", "Ask me before running"]) expect(goAhead(r), r).toBe(false);
  });
});

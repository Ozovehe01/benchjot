// The Referee (lib/ai/referee.ts, run by POST /api/agent): serious work (it ran code) isn't finished until
// a separate, strict reviewer accepts it; sent back, the agent goes on working with the review as its
// finish call's result; after MAX_REFEREE_ROUNDS the work ends with the last grade shown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = { rpc: async (name: string) => ({ data: name === "ai_claim" ? { wait: 0, why: null, claim: "c1" } : name === "ai_check" ? { wait: 0, why: null } : null, error: null }) };
vi.mock("@/lib/server/session", () => ({
  apiError: (kind: string, status: number) => new Response(JSON.stringify({ code: kind }), { status }),
  jsonError: (status: number, error: string) => new Response(JSON.stringify({ error }), { status }),
  requireSession: async () => ({ db }),
  readBody: async (request: Request, parse: (v: unknown) => { success: boolean; data?: unknown }) => parse(await request.json()).data,
}));
import { POST } from "@/app/api/agent/route";
import { REFEREE_HEAD, MAX_REFEREE_ROUNDS, REVIEW_ROUNDS, STANDARDS_HEAD, refereeDigest, refereeLine, refereeRounds, refereeView, isSerious, readReferee, readStandards, researchLine, isWriteUp, sourceLabel, standardsIn, withRefereeViews, withStandards } from "@/lib/ai/referee";
import { MEMORY_INTRO, editMemory, memorySection } from "@/lib/ai/memory";

const realFetch = globalThis.fetch;
const message = (content: unknown[]) =>
  new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "m", content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
let bodies: { system?: unknown; messages: { role: string; content: unknown }[]; tools?: { name: string }[] }[] = [];
function replies(...turns: unknown[][]) {
  let i = 0;
  globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init!.body)));
    return message(turns[Math.min(i++, turns.length - 1)]!);
  }) as typeof fetch;
}
const RAN = [
  { role: "user", content: [{ type: "text", text: "Train a model" }] },
  { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "run_cell", input: { cell: 1 } }] },
];
const post = (transcript: unknown[], results: unknown[] = [{ id: "toolu_1", text: "Ran cell 1: val loss 5.23, train 1.06" }]) =>
  POST(new Request("https://x/api/agent", { method: "POST", body: JSON.stringify({ request: "Train a model", language: "python", title: "T", note: "", steps: [], live: true, transcript, results }) }));
const FINISH = [{ type: "tool_use", id: "toolu_f", name: "finish", input: { answer: "Done: val loss 5.23. Next I'd try a char-level tokenizer." } }];
// The Referee's research: a web search that really returned the page it cites.
const SRC = "https://github.com/karpathy/nanoGPT";
const found = (source: string) => [
  { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "tiny shakespeare char val loss" } },
  { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [{ type: "web_search_result", url: SRC, title: "nanoGPT", encrypted_content: "x" }] },
  { type: "server_tool_use", id: "srvtoolu_2", name: "web_fetch", input: { url: SRC } },
  { type: "web_fetch_tool_result", tool_use_id: "srvtoolu_2", content: { type: "web_fetch_result", url: SRC, content: { type: "document", source: { type: "text", media_type: "text/plain", data: "nanoGPT README" } } } },
  { type: "text", text: JSON.stringify({ task: "char-level GPT on Tiny Shakespeare", benchmarks: [{ result: "val loss 1.47 (6 layers, 384 wide)", source }], target: "about 1.5 val loss in minutes on one GPU", methods: ["char-level, dropout 0.2"], practice: ["90/10 split"], pitfalls: ["double-shifted labels"] }) },
];
const RESEARCH = found(SRC);
const referee = (score: number, verdict: string) => [{ type: "text", text: JSON.stringify({ score, verdict, standard: "char-level ~1.5 val loss (nanoGPT)", problems: ["val loss 5.2 far from the standard"], next: ["train char-level"] }) }];

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  bodies = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("the Referee", () => {
  it("reviews a finish that ticks off the to-do list in the same turn, answering both calls", async () => {
    const both = [{ type: "tool_use", id: "toolu_p", name: "set_plan", input: { steps: ["a", "b"], done: 2 } }, ...FINISH];
    replies(both, RESEARCH, referee(60, "revise"), [{ type: "tool_use", id: "toolu_2", name: "edit_cell", input: { cell: 1, code: "print(1)" } }]);
    const reply = await (await post(RAN)).json();
    expect(reply.message).toContain("**Referee · 60/100 · sent back.**");
    const answer = JSON.stringify(bodies[3]!.messages.at(-1)!);
    expect(answer).toContain(`"tool_use_id":"toolu_p"`);
    expect(answer).toContain(`"tool_use_id":"toolu_f"`);
    expect(answer).toContain(REFEREE_HEAD);
  });

  it("reviews an answer written with no calls at all, sending the review as the next message", async () => {
    replies([{ type: "text", text: "All done: val loss 5.23." }], RESEARCH, referee(50, "revise"), [{ type: "tool_use", id: "toolu_2", name: "edit_cell", input: { cell: 1, code: "print(1)" } }]);
    const reply = await (await post(RAN)).json();
    expect(reply.message).toContain("**Referee · 50/100 · sent back.**");
    const answer = bodies[3]!.messages.at(-1)! as { role: string; content: { type: string; text?: string }[] };
    expect(answer.content[0]).toMatchObject({ type: "text" });
    expect(answer.content[0]!.text).toContain(REFEREE_HEAD);
    expect(refereeRounds([answer as never])).toBe(1);
  });

  it("sends weak serious work back: the agent's finish is answered with the review and it keeps working", async () => {
    replies(FINISH, RESEARCH, referee(55, "revise"), [{ type: "tool_use", id: "toolu_2", name: "edit_cell", input: { cell: 1, code: "print(1)" } }]);
    const reply = await (await post(RAN)).json();
    expect(reply.finished).toBeFalsy();
    expect(reply.calls).toMatchObject([{ tool: "edit_cell" }]);
    expect(reply.message).toContain("**Referee · 55/100 · sent back.**");
    // First the research: its own rules, the strongest model, web search and fetch.
    expect(JSON.stringify(bodies[1]!.system)).toContain("the Referee's researcher");
    expect((bodies[1] as { model?: string }).model).toBe("claude-opus-5-5");
    expect(bodies[1]!.tools!.map((t) => t.name)).toEqual(["web_search", "web_fetch"]);
    expect(reply.message).toContain("**The Referee researched the standard** (2 web lookups)");
    expect(reply.message).toContain(SRC);
    // Then the grade: a separate ask with the standard and its sources, the real outputs, no web needed.
    expect(JSON.stringify(bodies[2]!.system)).toContain("You are the Referee");
    expect((bodies[2] as { model?: string }).model).toBe("claude-opus-5-5");
    expect(bodies[2]!.tools).toBeUndefined();
    expect(JSON.stringify(bodies[2]!.messages)).toContain("val loss 5.23, train 1.06");
    expect(JSON.stringify(bodies[2]!.messages)).toContain(`Known result: val loss 1.47 (6 layers, 384 wide) ([github.com · nanoGPT](${SRC}))`);
    // The agent got the review as its finish call's result, and the turns keep it for the next step.
    const answer = bodies[3]!.messages.at(-1)!;
    expect(JSON.stringify(answer)).toContain(`"tool_use_id":"toolu_f"`);
    expect(JSON.stringify(answer)).toContain(REFEREE_HEAD);
    expect(JSON.stringify(reply.turns)).toContain(REFEREE_HEAD);
  });

  it("accepts strong work: it finishes with the grade", async () => {
    replies(FINISH, RESEARCH, referee(91, "accept"));
    const reply = await (await post(RAN)).json();
    expect(reply.finished).toBe(true);
    expect(reply.message).toContain("**Referee · 91/100 · accepted.**");
  });

  it("a score under the bar is never accepted, whatever the verdict says", () => {
    expect(readReferee(JSON.stringify({ score: 70, verdict: "accept" }))!.verdict).toBe("revise");
    expect(readReferee("not json")).toBeNull();
    // Text, code and citations around the verdict don't hide it.
    const around = `I checked {the standard} at https://x.org/a?b={c}.\n\n\`\`\`json\n${JSON.stringify({ score: 91, verdict: "accept", standard: "AUC {0.93}", problems: [], next: [], guide: "" })}\n\`\`\`\nSee {ref}.`;
    expect(readReferee(around)).toMatchObject({ score: 91, verdict: "accept", standard: "AUC {0.93}" });
  });

  it("stops sending back after the last round, with the grade shown", async () => {
    const earlier = Array.from({ length: MAX_REFEREE_ROUNDS }, (_, i) => [
      { role: "assistant", content: [{ type: "tool_use", id: `toolu_f${i}`, name: "finish", input: { answer: "x" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_f${i}`, content: `${REFEREE_HEAD} ${i + 1}/${MAX_REFEREE_ROUNDS}: 50/100` }] },
    ]).flat();
    const transcript = [...RAN, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] }, ...earlier, { role: "assistant", content: [{ type: "tool_use", id: "toolu_9", name: "run_cell", input: { cell: 1 } }] }];
    expect(refereeRounds(transcript as never)).toBe(MAX_REFEREE_ROUNDS);
    replies(FINISH);
    const reply = await (await post(transcript, [{ id: "toolu_9", text: "Ran cell 1: val loss 4.9" }])).json();
    expect(reply.finished).toBe(true);
    expect(reply.message).toContain(`still short after ${MAX_REFEREE_ROUNDS} rounds`);
    expect(bodies).toHaveLength(1); // no more reviews once the rounds are used
  });

  it("isn't asked about a plain answer (no code run)", async () => {
    replies(FINISH);
    const reply = await (await post([{ role: "user", content: [{ type: "text", text: "What is overfitting?" }] }], [])).json();
    expect(reply.finished).toBe(true);
    expect(bodies).toHaveLength(1);
    expect(isSerious([{ role: "user", content: [{ type: "text", text: "x" }] }] as never)).toBe(false);
    expect(refereeDigest("r", RAN as never, "a")).toContain("CALL run_cell");
  });

  it("after the review rounds it turns mentor: the worked plan from the standards goes to the agent", async () => {
    const earlier = Array.from({ length: REVIEW_ROUNDS }, (_, i) => [
      { role: "assistant", content: [{ type: "tool_use", id: `toolu_f${i}`, name: "finish", input: { answer: "x" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_f${i}`, content: `${REFEREE_HEAD} ${i + 1}/${MAX_REFEREE_ROUNDS}: 50/100` }] },
    ]).flat();
    const transcript = [...RAN, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] }, ...earlier, { role: "assistant", content: [{ type: "tool_use", id: "toolu_9", name: "run_cell", input: { cell: 1 } }] }];
    const guide = [{ type: "text", text: JSON.stringify({ score: 60, verdict: "revise", standard: "s", problems: ["p"], next: ["n"], guide: "Use a char-level model: 6 layers, 384 wide, lr 1e-3, 5000 steps; aim for val loss 1.5." }) }];
    replies(FINISH, RESEARCH, guide, [{ type: "tool_use", id: "toolu_2", name: "edit_cell", input: { cell: 1, code: "x" } }]);
    const reply = await (await post(transcript, [{ id: "toolu_9", text: "Ran cell 1: val loss 4.9" }])).json();
    expect(JSON.stringify(bodies[2]!.system)).toContain("referee it through");
    expect(JSON.stringify(bodies[3]!.messages.at(-1))).toContain("worked plan from the standards");
    expect(reply.message).toContain("guiding it through");
  });

  it("research that can't show a page it found gives no standard: the grade then searches for itself", async () => {
    replies(FINISH, found("https://made-up.example/result"), referee(55, "revise"), [{ type: "tool_use", id: "toolu_2", name: "edit_cell", input: { cell: 1, code: "x" } }]);
    const reply = await (await post(RAN)).json();
    expect(reply.message).not.toContain("researched the standard");
    expect(bodies[2]!.tools!.map((t) => t.name)).toEqual(["web_search", "web_fetch"]);
    expect(JSON.stringify(bodies[2]!.messages)).toContain("No standard researched yet");
  });

  it("as soon as serious work starts, the Referee researches the standard and the agent's calls go on", async () => {
    replies([{ type: "tool_use", id: "toolu_2", name: "run_cell", input: { cell: 1 } }], RESEARCH);
    const reply = await (
      await POST(new Request("https://x/api/agent", { method: "POST", body: JSON.stringify({ request: "Train a model", language: "python", title: "T", note: "", steps: [], live: true, transcript: RAN, results: [{ id: "toolu_1", text: "ok" }], noteId: "11111111-1111-4111-8111-111111111111" }) }))
    ).json();
    expect(reply.calls).toMatchObject([{ tool: "run_cell" }]);
    expect(reply.message).toContain("**The Referee researched the standard**");
    expect(bodies).toHaveLength(2);
  });

  it("the grade is the sum of its parts, and a weak result is never accepted", () => {
    const v = readReferee(JSON.stringify({ scores: { request: 20, validity: 25, result: 15, rigor: 15, evidence: 15 }, verdict: "accept" }))!;
    expect(v.score).toBe(90);
    expect(v.verdict).toBe("revise"); // result 15 is below the standard's bar
    const w = readReferee(JSON.stringify({ scores: { request: 20, validity: 99, result: 20, rigor: 15, evidence: 15 }, verdict: "accept", score: 40 }))!;
    expect(w.score).toBe(95); // parts are capped and added up; a stated total doesn't count
    expect(w.verdict).toBe("accept");
  });

  it("keeps only sources the research really found, and the card lives in the memory note", () => {
    const s = readStandards(String((RESEARCH.at(-1) as { text: string }).text), RESEARCH)!;
    expect(s.sources).toEqual([SRC]);
    expect(s.lookups).toBe(2);
    expect(s.card.startsWith(STANDARDS_HEAD)).toBe(true);
    expect(s.card).toContain("- Target here: about 1.5 val loss in minutes on one GPU");
    expect(readStandards(String((RESEARCH.at(-1) as { text: string }).text), [])).toBeNull();
    const mem = withStandards(MEMORY_INTRO, s.card, MEMORY_INTRO);
    expect(standardsIn(mem)).toBe(s.card);
    const again = withStandards(`${mem}\n## Notes\n- x\n`, `${STANDARDS_HEAD}\nnew\n- Target here: 2`, MEMORY_INTRO);
    expect(again).toContain("- Target here: 2");
    expect(again).not.toContain("about 1.5");
    expect(again).toContain("## Notes\n- x");
  });

  it("ask_referee is answered on the server in the same step, and the agent goes on", async () => {
    replies([{ type: "tool_use", id: "toolu_q", name: "ask_referee", input: { question: "What val loss is good on Tiny Shakespeare?" } }], [{ type: "text", text: "About 1.47 char-level (nanoGPT)." }], [{ type: "tool_use", id: "toolu_2", name: "edit_cell", input: { cell: 1, code: "x" } }]);
    const reply = await (await post(RAN)).json();
    expect(JSON.stringify(bodies[1]!.system)).toContain("It asks you a question");
    expect(JSON.stringify(bodies[2]!.messages.at(-1))).toContain("REFEREE ANSWER: About 1.47");
    expect(reply.calls).toMatchObject([{ tool: "edit_cell" }]);
    expect(reply.message).toContain("**Asked the Referee:**");
    expect(refereeRounds(reply.turns)).toBe(0); // an answer isn't a rejection
  });
});

describe("the experiment's memory", () => {
  it("adds a line under Learned, removes an exact line, refuses duplicates", () => {
    const a = editMemory(null, "Char-level beats BPE-2000 here (val 1.5 vs 5.2)", "");
    expect(a.text!.startsWith(MEMORY_INTRO.split("\n")[0]!)).toBe(true);
    expect(a.text).toContain("## Learned\n- Char-level beats BPE-2000 here (val 1.5 vs 5.2)");
    expect(editMemory(a.text, "Char-level beats BPE-2000 here (val 1.5 vs 5.2)", "").text).toBeNull();
    const b = editMemory(a.text, "", "- Char-level beats BPE-2000 here (val 1.5 vs 5.2)");
    expect(b.text).not.toContain("Char-level");
    expect(memorySection("- likes plots").includes("<memory>\n- likes plots\n</memory>")).toBe(true);
  });
});

describe("the Referee as the web app draws it", () => {
  it("reads back its own lines: research and each kind of grade, with their parts", () => {
    const r = refereeView(researchLine({ lookups: 14, kept: true, target: "About 0.98 CV accuracy (sklearn docs).", sources: [SRC, "https://scikit-learn.org/stable/x.html"] }))!;
    expect(r).toEqual({ kind: "research", lookups: 14, kept: true, target: "About 0.98 CV accuracy (sklearn docs).", sources: [SRC, "https://scikit-learn.org/stable/x.html"] });
    const v = readReferee(JSON.stringify({ scores: { request: 20, validity: 24, result: 22, rigor: 12, evidence: 15 }, verdict: "accept", standard: "0.98 (https://x.org)" }))!;
    expect(refereeView(refereeLine(v, false))).toEqual({ kind: "grade", score: 93, state: "accepted", parts: [{ name: "request", got: 20, most: 20 }, { name: "validity", got: 24, most: 25 }, { name: "result", got: 22, most: 25 }, { name: "rigor", got: 12, most: 15 }, { name: "evidence", got: 15, most: 15 }], text: "0.98 (https://x.org)" });
    const back = readReferee(JSON.stringify({ scores: { request: 10, validity: 20, result: 5, rigor: 5, evidence: 10 }, verdict: "revise", problems: ["far below 0.98"] }))!;
    expect(refereeView(refereeLine(back, false))).toMatchObject({ kind: "grade", score: 50, state: "sent back", text: "far below 0.98." });
    expect(refereeView(refereeLine({ ...back, guide: "plan" }, false))).toMatchObject({ state: "sent back" });
    expect(refereeView(refereeLine({ ...back, guide: "plan" }, false, true))).toMatchObject({ state: "guiding" });
    expect(refereeLine({ ...back, problems: ["First is weak.", "Second; ", "third"] }, false)).toContain("First is weak. Second. third.");
    expect(refereeView(refereeLine(back, true))).toMatchObject({ state: "short" });
    expect(refereeView("**Referee · couldn't review this time.** Ask again to have it reviewed.")).toEqual({ kind: "note", text: "couldn't review this time. Ask again to have it reviewed." });
  });

  it("splits an answer into Markdown and the Referee's cards, keeping the rest as it was", () => {
    const text = `Done: 0.96.\n\n- one\n- two\n\n${researchLine({ lookups: 3, kept: false, target: "0.98", sources: [SRC] })}\n\nMore text.\n\n**Referee · 91/100 · accepted.** Fine.`;
    const pieces = withRefereeViews(text);
    expect(pieces.map((p) => p.kind)).toEqual(["markdown", "research", "markdown", "grade"]);
    expect(pieces[0]).toEqual({ kind: "markdown", text: "Done: 0.96.\n\n- one\n- two" });
    expect(withRefereeViews("Just **bold** text.")).toEqual([{ kind: "markdown", text: "Just **bold** text." }]);
  });
});

describe("Referee: notes and runs from before the rename", () => {
  it("still draws the old Coach lines", () => {
    const g = refereeView("**Coach · 90/100 · accepted.** (request 18/20 · validity 23/25 · result 22/25 · rigor 13/15 · evidence 14/15) Fine.");
    expect(g).toMatchObject({ kind: "grade", score: 90, state: "accepted" });
    expect(refereeView("**Coach · 60/100 · coaching it through.** Weak.")).toMatchObject({ kind: "grade", state: "guiding" });
    expect(refereeView('**The Coach researched the standard** (12 web lookups, kept in "Assistant memory"). Target: 0.97')).toMatchObject({ kind: "research", lookups: 12, kept: true });
  });
  it("reads and replaces a standards card kept under the old heading", () => {
    const old = "intro\n\n## Standards (Coach research)\nline one\n- Task: x\n- Target here: y\n\n## Learned\n- z";
    expect(standardsIn(old)).toContain("- Target here: y");
    const next = withStandards(old, "## Standards (Referee research)\nnew\n- Task: a\n- Target here: b", "intro");
    expect(next).toContain("## Standards (Referee research)");
    expect(next).not.toContain("Coach research");
    expect(next).toContain("## Learned");
  });
});

describe("Referee: rounds counted across the rename", () => {
  it("counts reviews that started with the old head", () => {
    const t = [
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "COACH REVIEW 1/6: 60/100" }] },
      { role: "user", content: [{ type: "text", text: `${REFEREE_HEAD} 2/6: 70/100` }] },
    ];
    expect(refereeRounds(t as never)).toBe(2);
  });
});

describe("Referee research: only pages it read, primary sources first", () => {
  const answer = (benchmarks: { result: string; source: string }[]) => JSON.stringify({ task: "t", benchmarks, target: "0.99", methods: [], practice: [], pitfalls: [] });
  const search = (urls: string[]) => ({ type: "web_search_tool_result", tool_use_id: "s", content: urls.map((url) => ({ type: "web_search_result", url, title: "x", encrypted_content: "x" })) });
  const fetched = (url: string) => ({ type: "web_fetch_tool_result", tool_use_id: "f", content: { type: "web_fetch_result", url, content: { type: "document", source: { type: "text", media_type: "text/plain", data: "x" } } } });
  const BLOG = "https://dev.to/someone/digits-svm";
  const DOCS = "https://scikit-learn.org/stable/auto_examples/classification/plot_digits_classification.html";
  it("drops a result seen only in a search snippet", () => {
    expect(readStandards(answer([{ result: "0.99", source: BLOG }]), [search([BLOG])])).toBeNull();
  });
  it("keeps a page it opened, matched without www or the scheme", () => {
    const s = readStandards(answer([{ result: "0.97", source: "https://www.scikit-learn.org/stable/auto_examples/classification/plot_digits_classification.html" }]), [search([DOCS]), fetched(DOCS)])!;
    expect(s.sources).toHaveLength(1);
  });
  it("drops write-ups when a primary source was read, keeps them when nothing better was", () => {
    const both = readStandards(answer([{ result: "0.99", source: BLOG }, { result: "0.97", source: DOCS }]), [fetched(BLOG), fetched(DOCS)])!;
    expect(both.sources).toEqual([DOCS]);
    const only = readStandards(answer([{ result: "0.99", source: BLOG }]), [fetched(BLOG)])!;
    expect(only.sources).toEqual([BLOG]);
    expect(isWriteUp(BLOG)).toBe(true);
    expect(isWriteUp(DOCS)).toBe(false);
  });
});

describe("Referee: sources read as the site and the page", () => {
  it("labels a URL as host · page, without www or the file extension", () => {
    expect(sourceLabel("https://www.scikit-learn.org/stable/modules/cross_validation.html")).toBe("scikit-learn.org · cross_validation");
    expect(sourceLabel("https://arxiv.org/")).toBe("arxiv.org");
    expect(sourceLabel("not a url")).toBe("not a url");
  });
});

describe("shorten", () => {
  it("ends a long standard at a clause, never mid-word", async () => {
    const { shorten } = await import("@/lib/ai/referee");
    const long = "Exact match to reference figures; top pickup zones match the reference; credit-card tip about 22.64% of fare; schema and codes per the data dictionary " + "word ".repeat(60);
    const out = shorten(long, 200);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith("…")).toBe(true);
    expect(out).toMatch(/(dictionary|word|fare)…$/);
    expect(shorten("short", 200)).toBe("short");
  });
});

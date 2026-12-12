// try_code (throwaway runs outside the note, the coding-agent terminal) and the check before a
// Python run (SWE-agent's lint guardrail): research-backed tools of 12 Dec 2026.
import { describe, expect, it } from "vitest";
import { AGENT_TOOLS, agentRules, makeCall, parseAgentReply, type AgentCell, type AgentNote, type ScratchRun } from "@/lib/ai/agent";
import { withoutMagics } from "@/lib/run/ruff";

const undo = () => ({ added: [] as string[], changed: [] as { id: string; code: string }[], note: [] });

function note(cells: AgentCell[], opts: { problems?: { line: number; message: string }[]; scratch?: ScratchRun } = {}) {
  const ran: string[] = [];
  const tried: { language: string; code: string; where: string }[] = [];
  const n: AgentNote = {
    read: async () => ({ title: "T", body: "", cells }),
    add: async () => "x",
    setCode: async () => {},
    setBody: async () => {},
    remove: async () => {},
    run: async (id) => {
      ran.push(id);
      const c = cells.find((x) => x.id === id)!;
      c.last_run = { outcome: "ok", stdout: "4\n", stderr: "", error_line: null, line: null, ms: 10, where: "browser", code_hash: "", ran_at: "2026-12-12T10:00:00.000Z" };
    },
    check: async () => opts.problems ?? [],
    scratch: async (language, code, where) => {
      tried.push({ language, code, where });
      return opts.scratch ?? { outcome: "ok", stdout: "Index(['a', 'b'])\n", stderr: "", ms: 300, where };
    },
  };
  return { n, ran, tried };
}

const pyCell = (content: string): AgentCell => ({ id: "c1", language: "python", content, last_run: null, note_before: "", note_after: "" });

describe("try_code", () => {
  it("is a tool the model has, and the rules say when to use it", () => {
    expect(AGENT_TOOLS.map((t) => t.function.name)).toContain("try_code");
    expect(agentRules("python")).toMatch(/Look before you write: try_code/);
  });

  it("is read from a reply, defaulting its language to the note's", () => {
    const r = parseAgentReply("python", JSON.stringify({ message: "Looking", calls: [{ tool: "try_code", language: "nope", code: "print(1)\r\n", where: "server" }] }));
    expect(r.calls).toEqual([{ tool: "try_code", language: "python", code: "print(1)", where: "server" }]);
  });

  it("runs Python on the device by default and other languages on the server, touching no cell", async () => {
    const { n, ran, tried } = note([]);
    const a = await makeCall({ tool: "try_code", language: "python", code: "print(df.columns)" }, n, undo());
    await makeCall({ tool: "try_code", language: "julia", code: "println(1)", where: "device" }, n, undo());
    expect(tried.map((t) => t.where)).toEqual(["device", "server"]);
    expect(ran).toEqual([]);
    expect(a.result).toMatch(/ran without error in 300 ms[\s\S]*Index\(\['a', 'b'\]\)/);
    expect(a.action).toMatchObject({ text: "Tried Python code · 300 ms", tone: "ok" });
  });

  it("reads back a failure, with the API-drift hint when it fits", async () => {
    const { n } = note([], { scratch: { outcome: "error", stdout: "", stderr: "TypeError: fit() got an unexpected keyword argument 'verbose'", ms: 2000, where: "server" } });
    const a = await makeCall({ tool: "try_code", language: "python", code: "m.fit(X, verbose=1)", where: "server" }, n, undo());
    expect(a.result).toMatch(/failed on the server after 2\.0 s[\s\S]*unexpected keyword[\s\S]*library API that changed/);
    expect(a.action.tone).toBe("fail");
    expect(a.action.text).toMatch(/^Tried Python code on the server · failed: TypeError/);
  });
});

describe("the check before a Python run", () => {
  it("doesn't run code that would fail at once, then runs it if asked again unchanged", async () => {
    const c = pyCell("print(df.head())");
    const { n, ran } = note([c], { problems: [{ line: 1, message: "Undefined name `df`" }] });
    const first = await makeCall({ tool: "run_cell", cell: 1 }, n, undo());
    expect(ran).toEqual([]);
    expect(first.result).toMatch(/wasn't run: it would fail at once \(line 1: Undefined name `df`\)\. Each cell is its own program/);
    expect(first.action).toMatchObject({ text: "Checked cell 1 · not run, 1 problem", tone: "fail" });
    await makeCall({ tool: "run_cell", cell: 1 }, n, undo());
    expect(ran).toEqual(["c1"]);
  });

  it("runs clean code, and never checks other languages", async () => {
    const r = { ...pyCell("x <- 1"), language: "r" as const };
    const { n, ran } = note([pyCell("print(2+2)")]);
    await makeCall({ tool: "run_cell", cell: 1 }, n, undo());
    const bad = note([r], { problems: [{ line: 1, message: "SyntaxError" }] });
    await makeCall({ tool: "run_cell", cell: 1 }, bad.n, undo());
    expect(ran).toEqual(["c1"]);
    expect(bad.ran).toEqual(["c1"]);
  });

  it("checks try_code's Python too", async () => {
    const { n, tried } = note([], { problems: [{ line: 2, message: "Expected ')', found newline" }] });
    const a = await makeCall({ tool: "try_code", language: "python", code: "x = (1,\nprint(x" }, n, undo());
    expect(tried).toEqual([]);
    expect(a.result).toMatch(/wasn't run: it would fail at once \(line 2/);
  });

  it("reads notebook lines as the runner does, so they aren't syntax errors", () => {
    expect(withoutMagics("%matplotlib inline\nimport x\n  !pip install y\ns = '%d' % 3")).toBe("pass  # %matplotlib inline\nimport x\n  pass  # !pip install y\ns = '%d' % 3");
  });
});

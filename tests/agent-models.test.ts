// The Assistant's model tools (lib/ai/agent.ts modelCall): find_models, list_models, get_model,
// try_model, download_model and push_model, made on a fake model lab; and the GPU rule: a try needs
// the user's agreement to GPU use, as a server run does.
import { describe, expect, it } from "vitest";
import { GPU_ASK, makeCall, runAgent, type AgentNote, type AgentReply, type ModelLab } from "@/lib/ai/agent";
import type { LabEntry } from "@/lib/lab/models";

const LORA: LabEntry = { path: "models/qwen-lora", kind: "lora", size: 84_000_000, modified: "2026-11-29T10:00:00Z", base: "Qwen/Qwen3-1.7B", generates: true };
const CLF: LabEntry = { path: "clf.joblib", kind: "sklearn", size: 2_400_000, modified: "2026-11-28T10:00:00Z" };

function fakeLab() {
  const calls: unknown[][] = [];
  const lab: ModelLab = {
    find: async (q, task) => (calls.push(["find", q, task]), [{ id: "Qwen/Qwen3-0.6B", task: "text-generation", library: "transformers", params: 751632384, downloads: 13, likes: 2, gated: false, modified: null }, { id: "meta/llama", task: "text-generation", library: "transformers", params: 1.2e9, downloads: 4, likes: 1, gated: true, modified: null }]),
    list: async () => (calls.push(["list"]), [LORA, CLF, { path: "checkpoints", kind: "folder", size: 1, modified: "" }]),
    get: async (repo) => (calls.push(["get", repo]), { path: "models/Qwen3-0.6B", bytes: 1_500_000_000 }),
    try: async (e, p) => (calls.push(["try", e.path, p]), { reply: "Hello.", error: null }),
    download: async (e) => (calls.push(["download", e.path]), "https://x.modal.run/tok/qwen-lora.zip"),
    push: async (e, repo, priv) => (calls.push(["push", e.path, repo, priv]), { repo: `ada/${repo}`, url: `https://huggingface.co/ada/${repo}` }),
  };
  return { lab, calls };
}
const noteWith = (models: ModelLab): AgentNote => ({ read: async () => ({ title: "T", body: "", cells: [] }), add: async () => "c", setCode: async () => {}, run: async () => {}, remove: async () => {}, setBody: async () => {}, models });
const undo = () => ({ added: [], changed: [], note: [] });

describe("model tools", () => {
  it("find_models lists real models with task, size and gated", async () => {
    const { lab, calls } = fakeLab();
    const r = await makeCall({ tool: "find_models", query: "qwen", task: "text-generation" }, noteWith(lab), undo());
    expect(calls[0]).toEqual(["find", "qwen", "text-generation"]);
    expect(r.result).toContain("- Qwen/Qwen3-0.6B — text-generation; 752M parameters; 13 downloads");
    expect(r.result).toContain("meta/llama — text-generation; 1.2B parameters; 4 downloads; gated");
  });
  it("list_models shows the lab's models (not folders) and which can be tried", async () => {
    const { lab } = fakeLab();
    const r = await makeCall({ tool: "list_models" }, noteWith(lab), undo());
    expect(r.result).toContain("- models/qwen-lora — LoRA adapter (Qwen/Qwen3-1.7B), 80 MB, can be tried");
    expect(r.result).toContain("- clf.joblib — scikit-learn / joblib, 2.3 MB");
    expect(r.result).not.toContain("checkpoints");
  });
  it("get_model copies it and says how a cell loads it", async () => {
    const { lab } = fakeLab();
    const r = await makeCall({ tool: "get_model", repo: "Qwen/Qwen3-0.6B" }, noteWith(lab), undo());
    expect(r.result).toContain("into the lab at models/Qwen3-0.6B");
    expect(r.result).toContain(`f"{os.environ['BJ_LAB']}/models/Qwen3-0.6B"`);
  });
  it("try_model needs a text-generation model; a path with /lab/ in front is still found", async () => {
    const { lab, calls } = fakeLab();
    expect((await makeCall({ tool: "try_model", model: "clf.joblib", prompt: "hi" }, noteWith(lab), undo())).result).toMatch(/isn't a text-generation model/);
    const r = await makeCall({ tool: "try_model", model: "/lab/models/qwen-lora", prompt: "hi" }, noteWith(lab), undo());
    expect(r.result).toBe("models/qwen-lora replied: Hello.");
    expect(calls.at(-1)).toEqual(["try", "models/qwen-lora", "hi"]);
  });
  it("download_model gives a link; push_model is private unless asked for public; unknown models are named", async () => {
    const { lab, calls } = fakeLab();
    expect((await makeCall({ tool: "download_model", model: "models/qwen-lora" }, noteWith(lab), undo())).result).toContain("https://x.modal.run/tok/qwen-lora.zip");
    await makeCall({ tool: "push_model", model: "models/qwen-lora", repo: "", public: false }, noteWith(lab), undo());
    expect(calls.at(-1)).toEqual(["push", "models/qwen-lora", "qwen-lora", true]);
    await makeCall({ tool: "push_model", model: "clf.joblib", repo: "n87", public: true }, noteWith(lab), undo());
    expect(calls.at(-1)).toEqual(["push", "clf.joblib", "n87", false]);
    expect((await makeCall({ tool: "push_model", model: "nope", repo: "", public: false }, noteWith(lab), undo())).result).toMatch(/There's no nope in the lab/);
  });
  it("a failure says why, in its own words", async () => {
    const { lab } = fakeLab();
    const failing = { ...lab, get: async () => Promise.reject(new Error("Gated: request access on its Hugging Face page, then try again.")) };
    const r = await makeCall({ tool: "get_model", repo: "meta/llama" }, noteWith(failing), undo());
    expect(r.result).toBe("Couldn't get meta/llama: Gated: request access on its Hugging Face page, then try again.");
    expect(r.action.tone).toBe("fail");
  });
});

describe("try_model and GPU use", () => {
  const go = async (gpuOk: boolean | undefined) => {
    const { lab, calls } = fakeLab();
    const replies: AgentReply[] = [
      { message: "Trying it.", calls: [{ tool: "try_model", model: "models/qwen-lora", prompt: "hi" }], done: false, ...(gpuOk !== undefined ? { gpuOk } : {}) },
      { message: "Done.", calls: [], done: true, finished: true },
    ];
    const bodies: { steps: { results: string[] }[] }[] = [];
    await runAgent("try my model", noteWith(lab), async (b) => (bodies.push(structuredClone(b) as never), replies.shift()!), () => {}, undo(), new AbortController().signal);
    return { calls, result: bodies[1]!.steps.at(-1)!.results[0]! };
  };
  it("without the user's agreement it isn't run, and the agent is told to ask", async () => {
    const { calls, result } = await go(false);
    expect(calls.some((c) => c[0] === "try")).toBe(false);
    expect(result).toContain(GPU_ASK);
  });
  it("with it, it runs", async () => {
    const { calls, result } = await go(true);
    expect(calls.some((c) => c[0] === "try")).toBe(true);
    expect(result).toBe("models/qwen-lora replied: Hello.");
  });
});

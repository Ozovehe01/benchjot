// The Models library's shared rules (lib/lab/models.ts): paths stay inside the lab, the code that loads
// each kind, the try run's code (the prompt never in it), reading its reply, and that the lab scan and the
// file server are real Python.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canTry, loadCode, readReply, SCAN_LAB, SERVE_FILE, tryCode, validLabPath } from "@/lib/lab/models";

describe("lab paths", () => {
  it("only plain paths inside the lab", () => {
    for (const ok of ["models/my-llm", "a.gguf", "models/v2/model.onnx"]) expect(validLabPath(ok), ok).toBe(true);
    for (const bad of ["", "/etc/passwd", "../x", "models/../../x", "models/", "a b", "models/$(id)", "./x"]) expect(validLabPath(bad), bad).toBe(false);
  });
});

describe("using a model", () => {
  it("each kind's load code reads it from BJ_LAB", () => {
    expect(loadCode({ path: "models/a", kind: "lora", base: "Qwen/Qwen3-0.6B" })).toContain('AutoTokenizer.from_pretrained("Qwen/Qwen3-0.6B")');
    expect(loadCode({ path: "models/a", kind: "transformers" })).toContain(`f"{os.environ['BJ_LAB']}/models/a"`);
    expect(loadCode({ path: "m.joblib", kind: "sklearn" })).toContain("joblib.load");
  });
  it("only text-generation models are tried with a prompt", () => {
    expect(canTry({ kind: "lora", generates: true })).toBe(true);
    expect(canTry({ kind: "transformers", generates: false })).toBe(false);
    expect(canTry({ kind: "gguf" })).toBe(false);
  });
  it("the try run reads the prompt from the environment, never from its code", () => {
    const code = tryCode({ path: "models/a", kind: "lora", base: "b/c" });
    expect(code).toContain('os.environ["BJ_PROMPT"]');
    expect(code).toContain("merge_and_unload()");
    expect(readReply("noise\n<<REPLY>>Hello there<<END>>\n")).toBe("Hello there");
    expect(readReply("Traceback …")).toBeNull();
  });
});

describe("the lab scan finds models by what they are", () => {
  it("LoRA adapters, transformers models, files by type, and other folders", () => {
    const lab = mkdtempSync(join(tmpdir(), "lab-"));
    mkdirSync(join(lab, "models/lora1"), { recursive: true });
    writeFileSync(join(lab, "models/lora1/adapter_config.json"), JSON.stringify({ base_model_name_or_path: "Qwen/Qwen3-0.6B" }));
    writeFileSync(join(lab, "models/lora1/adapter_model.safetensors"), "x".repeat(100));
    mkdirSync(join(lab, "models/full/checkpoint-10"), { recursive: true });
    writeFileSync(join(lab, "models/full/config.json"), JSON.stringify({ architectures: ["Qwen3ForCausalLM"] }));
    writeFileSync(join(lab, "models/full/model.safetensors"), "y".repeat(50));
    writeFileSync(join(lab, "tiny.gguf"), "g");
    mkdirSync(join(lab, "data"));
    writeFileSync(join(lab, "data/clean.csv"), "a,b\n");
    const out = JSON.parse(execFileSync("python3", ["-c", SCAN_LAB], { env: { ...process.env, BJ_LAB: lab } }).toString()) as { path: string; kind: string; base?: string; generates?: boolean; size: number }[];
    const by = Object.fromEntries(out.map((e) => [e.path, e]));
    expect(by["models/lora1"]).toMatchObject({ kind: "lora", base: "Qwen/Qwen3-0.6B", generates: true });
    expect(by["models/full"]).toMatchObject({ kind: "transformers", base: "Qwen3ForCausalLM", generates: true });
    expect(by["tiny.gguf"]).toMatchObject({ kind: "gguf" });
    expect(by["data"]).toMatchObject({ kind: "folder" });
    expect(out.some((e) => e.path.includes("checkpoint-"))).toBe(false);
  });
  it("the file server is valid Python", () => {
    expect(() => execFileSync("python3", ["-c", `import ast; ast.parse(${JSON.stringify(SERVE_FILE)})`])).not.toThrow();
  });
});

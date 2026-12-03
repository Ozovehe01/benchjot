// Push to Hugging Face (lib/lab/models.ts, POST /api/lab/push): repo names, the model card, and the
// push script itself, run as real Python against a stand-in for huggingface_hub that records each call.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelCard, PUSH_CODE, readPush, repoNameFor, validRepoName } from "@/lib/lab/models";

describe("repo names", () => {
  it("only names Hugging Face takes", () => {
    for (const ok of ["my-llm", "qwen_support.v2", "A1"]) expect(validRepoName(ok), ok).toBe(true);
    for (const bad of ["", "-x", ".x", "a b", "a/b", "a..b", "x.git", "x".repeat(97)]) expect(validRepoName(bad), bad).toBe(false);
  });
  it("a model's name becomes one, its file extension dropped", () => {
    expect(repoNameFor("models/qwen-support-lora")).toBe("qwen-support-lora");
    expect(repoNameFor("clf.joblib")).toBe("clf");
    expect(repoNameFor("models/q4.gguf")).toBe("q4");
    expect(repoNameFor("w/my net (v2).pt")).toBe("my-net-v2");
  });
});

describe("the model card", () => {
  it("tells the Hub its library and base model, and shows how to load it", () => {
    const card = modelCard({ path: "models/m", kind: "lora", base: "Qwen/Qwen3-1.7B", generates: true });
    expect(card.startsWith("---\nlibrary_name: peft\nbase_model: Qwen/Qwen3-1.7B\n---\n")).toBe(true);
    expect(card).toContain('AutoPeftModelForCausalLM.from_pretrained("{{REPO}}")');
    expect(modelCard({ path: "m.gguf", kind: "gguf" })).toContain("ollama run hf.co/{{REPO}}");
    expect(modelCard({ path: "w.pt", kind: "pytorch" }).startsWith("# w.pt")).toBe(true); // no library tag: no front matter
  });
});

describe("readPush", () => {
  it("reads where it went, or the refusal; anything else is null", () => {
    expect(readPush('x\n<<PUSHED>>{"repo": "ada/m", "url": "https://huggingface.co/ada/m"}<<END>>')).toEqual({ repo: "ada/m", url: "https://huggingface.co/ada/m" });
    expect(readPush('<<PUSH_FAILED>>{"status": 403, "message": "no"}<<END>>')).toEqual({ status: 403, message: "no" });
    expect(readPush('<<PUSHED>>{"repo": "x", "url": "https://evil.example/x"}<<END>>')).toBeNull();
    expect(readPush("Traceback ...")).toBeNull();
  });
});

describe("the push script (real Python)", () => {
  const dir = mkdtempSync(join(tmpdir(), "bj-push-"));
  mkdirSync(join(dir, "stub/huggingface_hub"), { recursive: true });
  writeFileSync(
    join(dir, "stub/huggingface_hub/__init__.py"),
    `import json, os
CALLS = []
class HfApi:
    def __init__(self, token): CALLS.append(["token", token])
    def whoami(self): return {"name": "ada"}
    def create_repo(self, repo, repo_type, private, exist_ok): CALLS.append(["create", repo, private])
    def upload_file(self, path_or_fileobj, path_in_repo, repo_id, commit_message):
        CALLS.append(["file", path_in_repo, path_or_fileobj.decode() if isinstance(path_or_fileobj, bytes) else "<file>"])
        if os.environ.get("FAIL"):
            from huggingface_hub.utils import HfHubHTTPError
            raise HfHubHTTPError("403 Forbidden: no rights\\ndetail")
    def upload_folder(self, folder_path, repo_id, commit_message, ignore_patterns): CALLS.append(["folder", sorted(os.listdir(folder_path)), ignore_patterns])
import atexit; atexit.register(lambda: print("CALLS" + json.dumps(CALLS)))
`,
  );
  writeFileSync(join(dir, "stub/huggingface_hub/utils.py"), "class HfHubHTTPError(Exception):\n    def __init__(self, m):\n        super().__init__(m)\n        self.response = type('R', (), {'status_code': 403})()\n");
  mkdirSync(join(dir, "lab/models/REPORT-net"), { recursive: true });
  writeFileSync(join(dir, "lab/models/REPORT-net/adapter_model.safetensors"), "w");
  writeFileSync(join(dir, "lab/clf.joblib"), "k");
  const push = (path: string, card: string, extra: Record<string, string> = {}) => {
    const out = execFileSync("python3", ["-c", PUSH_CODE], { env: { ...process.env, PYTHONPATH: join(dir, "stub"), BJ_LAB: join(dir, "lab"), BJ_PATH: path, BJ_REPO: "r", BJ_PRIVATE: "1", HF_TOKEN: "t", BJ_CARD: card, ...extra }, encoding: "utf8" });
    return { result: readPush(out), calls: JSON.parse(out.split("CALLS")[1]!) as unknown[][] };
  };

  it("a folder: a private repo, the card with the real repo in it, then the folder", () => {
    const card = modelCard({ path: "models/REPORT-net", kind: "lora", base: "b/c", generates: true });
    const { result, calls } = push("models/REPORT-net", card);
    expect(result).toEqual({ repo: "ada/r", url: "https://huggingface.co/ada/r" });
    expect(calls[1]).toEqual(["create", "ada/r", true]);
    expect(calls[2]![0]).toBe("file");
    expect(calls[2]![2]).toContain("# REPORT-net"); // a name with REPO in it stays as it is
    expect(calls[2]![2]).toContain('from_pretrained("ada/r")');
    expect(calls[3]).toEqual(["folder", ["adapter_model.safetensors"], ["checkpoint-*", "checkpoint-*/**", ".*", "**/.*"]]);
  });
  it("a file: the card, then the file; a refusal is reported, not raised", () => {
    expect(push("clf.joblib", "card", { BJ_PRIVATE: "0" }).calls.map((c) => c.slice(0, 2))).toEqual([["token", "t"], ["create", "ada/r"], ["file", "README.md"], ["file", "clf.joblib"]]);
    expect(push("clf.joblib", "card", { FAIL: "1" }).result).toEqual({ status: 403, message: "403 Forbidden: no rights" });
  });
});

// Find and get models (lib/lab/models.ts, lib/server/model-search.ts): the search's reading of
// Hugging Face's answer, sizes, ids, the code that loads a model from the Hub, and the Get script run
// as real Python against a stand-in for huggingface_hub.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatParams, GET_CODE, gotPath, hubLoad, readGot, validModelId } from "@/lib/lab/models";
import { searchModels } from "@/lib/server/model-search";

describe("Find models", () => {
  it("reads Hugging Face's answer: task, library, size, gated", async () => {
    let asked = "";
    const fake = (async (u: string) => {
      asked = u;
      return new Response(JSON.stringify([{ id: "Qwen/Qwen3-0.6B", pipeline_tag: "text-generation", library_name: "transformers", safetensors: { total: 751632384 }, downloads: 13, likes: 2, gated: false, lastModified: "2025-07-26T03:46:27.000Z" }, { id: "meta/x", gated: "manual" }, { nope: 1 }]));
    }) as unknown as typeof fetch;
    const found = await searchModels("qwen", "text-generation", 20, fake);
    expect(asked).toContain("search=qwen");
    expect(asked).toContain("pipeline_tag=text-generation");
    expect(asked).toContain("sort=downloads");
    expect(found).toEqual([
      { id: "Qwen/Qwen3-0.6B", task: "text-generation", library: "transformers", params: 751632384, downloads: 13, likes: 2, gated: false, modified: "2025-07-26T03:46:27.000Z" },
      { id: "meta/x", task: null, library: null, params: null, downloads: 0, likes: 0, gated: true, modified: null },
    ]);
  });
  it("sizes, ids and where a got model goes", () => {
    expect([formatParams(751632384), formatParams(1.72e9), formatParams(14.7e9), formatParams(66e6), formatParams(null)]).toEqual(["752M", "1.7B", "15B", "66M", null]);
    for (const ok of ["Qwen/Qwen3-0.6B", "sentence-transformers/all-MiniLM-L6-v2"]) expect(validModelId(ok), ok).toBe(true);
    for (const bad of ["qwen", "a/b/c", "../x", "a/..b", "a b/c", "/x"]) expect(validModelId(bad), bad).toBe(false);
    expect(gotPath("Qwen/Qwen3-0.6B")).toBe("models/Qwen3-0.6B");
  });
  it("the code that loads a model from the Hub, by what it is", () => {
    expect(hubLoad({ id: "Qwen/Q", task: "text-generation", library: "transformers" })).toContain('AutoModelForCausalLM.from_pretrained("Qwen/Q")');
    expect(hubLoad({ id: "s/m", task: "sentence-similarity", library: "sentence-transformers" })).toContain('SentenceTransformer("s/m")');
    expect(hubLoad({ id: "g/v", task: "image-classification", library: "transformers" })).toContain('pipeline("image-classification", model="g/v")');
  });
});

describe("the Get script (real Python)", () => {
  const dir = mkdtempSync(join(tmpdir(), "bj-get-"));
  mkdirSync(join(dir, "stub/huggingface_hub"), { recursive: true });
  mkdirSync(join(dir, "lab"));
  writeFileSync(
    join(dir, "stub/huggingface_hub/__init__.py"),
    `import json, os
CALLS = []
class S:
    def __init__(self, n, b): self.rfilename, self.size = n, b
class HfApi:
    def __init__(self, token): CALLS.append(["token", token])
    def model_info(self, repo, files_metadata):
        if os.environ.get("FAIL"):
            from huggingface_hub.utils import HfHubHTTPError
            raise HfHubHTTPError("403 Client Error: gated")
        return type("I", (), {"siblings": [S("config.json", 1), S("model.safetensors", 100), S("pytorch_model.bin", 100), S("onnx/model.onnx", 50), S("README.md", 2)]})()
def snapshot_download(repo, local_dir, token, ignore_patterns):
    CALLS.append(["download", repo, local_dir.split("/lab/")[1], sorted(ignore_patterns)[:3]])
import atexit; atexit.register(lambda: print("CALLS" + json.dumps(CALLS)))
`,
  );
  writeFileSync(join(dir, "stub/huggingface_hub/utils.py"), "class HfHubHTTPError(Exception):\n    def __init__(self, m):\n        super().__init__(m)\n        self.response = type('R', (), {'status_code': 403})()\n");
  const get = (extra: Record<string, string> = {}) => {
    const out = execFileSync("python3", ["-c", GET_CODE], { env: { ...process.env, PYTHONPATH: join(dir, "stub"), BJ_LAB: join(dir, "lab"), BJ_REPO: "Qwen/Qwen3-0.6B", BJ_MAX_BYTES: "1000", HF_TOKEN: "t", ...extra }, encoding: "utf8" });
    return { result: readGot(out), calls: JSON.parse(out.split("CALLS")[1]!) as unknown[][] };
  };
  it("copies one set of weights (safetensors, not .bin or ONNX) into models/<name>", () => {
    const { result, calls } = get();
    expect(result).toEqual({ path: "models/Qwen3-0.6B", bytes: 103 });
    expect(calls[1]).toEqual(["download", "Qwen/Qwen3-0.6B", "models/Qwen3-0.6B", ["*.bin", "*.ckpt", "*.gguf"]]);
  });
  it("refuses one too large, before downloading, and reports a refusal", () => {
    const big = get({ BJ_MAX_BYTES: "50" });
    expect(big.result).toEqual({ status: 413, message: "0.0 GB" });
    expect(big.calls.some((c) => c[0] === "download")).toBe(false);
    expect(get({ FAIL: "1" }).result).toEqual({ status: 403, message: "403 Client Error: gated" });
  });
});

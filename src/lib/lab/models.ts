// The Models library's shared rules (browser and server): what a saved model in the user's lab
// storage (/lab, a server volume) is, the path rules that keep a request inside the lab, the code that
// loads each kind in a cell, and the code that tries one out. The server lists the lab with SCAN_LAB
// (src/lib/server/lab.ts); nothing here touches the network.

/** What the lab holds at a path, as SCAN_LAB recognises it. */
export type ModelKind = "lora" | "transformers" | "sentence-transformers" | "gguf" | "onnx" | "sklearn" | "pytorch" | "keras" | "folder";

export interface LabEntry {
  /** Path inside the lab, e.g. "models/my-llm" (never starts with "/" or contains ".."). */
  path: string;
  kind: ModelKind;
  /** Bytes, all files included. */
  size: number;
  /** Last change, ISO time. */
  modified: string;
  /** For a LoRA adapter: the base model it adapts; for a transformers model: its architecture. */
  base?: string;
  /** A text-generation model (try it with a prompt). */
  generates?: boolean;
}

/** Where the lab is mounted in a server run. */
export const LAB_ROOT = "/lab";

/** Whether `p` is a safe path inside the lab: letters, digits, . _ - and / between parts; no "..", no leading "/". */
export function validLabPath(p: string): boolean {
  if (!p || p.length > 400 || p.startsWith("/") || p.endsWith("/")) return false;
  return p.split("/").every((part) => part.length > 0 && part !== "." && part !== ".." && /^[A-Za-z0-9._-]+$/.test(part));
}

/** A size as the Models page shows it: 80 MB, 1.4 GB, 12 KB. */
export const labSize = (b: number) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(b >= 10 << 20 ? 0 : 1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);

/** A model's own name (the last part of its path) and the folder it is in ("" at the top of the lab). */
export const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const folderOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));

export const KIND_LABEL: Record<ModelKind, string> = {
  lora: "LoRA adapter",
  transformers: "Transformers model",
  "sentence-transformers": "Embedding model",
  gguf: "GGUF (llama.cpp)",
  onnx: "ONNX",
  sklearn: "scikit-learn / joblib",
  pytorch: "PyTorch weights",
  keras: "Keras model",
  folder: "Folder",
};

/** Whether the Models page can try `e` with a prompt (a text-generation model: a LoRA adapter or a causal LM). */
export const canTry = (e: Pick<LabEntry, "kind" | "generates">) => (e.kind === "lora" || e.kind === "transformers") && e.generates === true;

/** The lines that load `e` in a server cell (the path through BJ_LAB, so it works wherever the lab is mounted). */
export function loadCode(e: Pick<LabEntry, "path" | "kind" | "base">): string {
  const at = `f"{os.environ['BJ_LAB']}/${e.path}"`;
  const head = "import os\n";
  switch (e.kind) {
    case "lora":
      return `${head}from peft import AutoPeftModelForCausalLM\nfrom transformers import AutoTokenizer\nmodel = AutoPeftModelForCausalLM.from_pretrained(${at})\ntokenizer = AutoTokenizer.from_pretrained(${e.base ? JSON.stringify(e.base) : at})\nmodel = model.merge_and_unload()`;
    case "transformers":
      return `${head}from transformers import AutoModelForCausalLM, AutoTokenizer\nmodel = AutoModelForCausalLM.from_pretrained(${at})\ntokenizer = AutoTokenizer.from_pretrained(${at})`;
    case "sentence-transformers":
      return `${head}from sentence_transformers import SentenceTransformer\nmodel = SentenceTransformer(${at})\nvectors = model.encode(["first sentence", "second sentence"])`;
    case "sklearn":
      return `${head}import joblib\nmodel = joblib.load(${at})`;
    case "pytorch":
      return `${head}import torch\nstate = torch.load(${at}, map_location="cpu")`;
    case "keras":
      return `${head}import keras\nmodel = keras.models.load_model(${at})`;
    case "onnx":
      return `# pip: onnxruntime\n${head}import onnxruntime as ort\nsession = ort.InferenceSession(${at})`;
    case "gguf":
      return `# pip: llama-cpp-python\n${head}from llama_cpp import Llama\nmodel = Llama(model_path=${at})`;
    default:
      return `${head}print(os.listdir(${at}))`;
  }
}

/**
 * The code a "Try it" run executes: load the model from the lab and generate a reply to the prompt
 * (BJ_PROMPT, an environment variable, so the prompt is never code). Prints the reply between marks.
 */
export function tryCode(e: Pick<LabEntry, "path" | "kind" | "base">, maxNewTokens = 200): string {
  const load =
    e.kind === "lora"
      ? `from peft import AutoPeftModelForCausalLM\nmodel = AutoPeftModelForCausalLM.from_pretrained(path, torch_dtype=dtype).merge_and_unload()\ntry:\n    tok = AutoTokenizer.from_pretrained(path)\nexcept Exception:\n    tok = AutoTokenizer.from_pretrained(${JSON.stringify(e.base ?? "")})`
      : `model = AutoModelForCausalLM.from_pretrained(path, torch_dtype=dtype)\ntok = AutoTokenizer.from_pretrained(path)`;
  return [
    "import os, torch",
    "from transformers import AutoModelForCausalLM, AutoTokenizer",
    `path = os.path.join(os.environ["BJ_LAB"], ${JSON.stringify(e.path)})`,
    'device = "cuda" if torch.cuda.is_available() else "cpu"',
    'dtype = torch.float16 if device == "cuda" else torch.float32',
    load,
    "model = model.to(device).eval()",
    'prompt = os.environ["BJ_PROMPT"]',
    "if getattr(tok, 'chat_template', None):",
    '    ids = tok.apply_chat_template([{"role": "user", "content": prompt}], add_generation_prompt=True, return_tensors="pt").to(device)',
    "else:",
    '    ids = tok(prompt, return_tensors="pt").input_ids.to(device)',
    "with torch.no_grad():",
    `    out = model.generate(ids, max_new_tokens=${maxNewTokens}, do_sample=True, temperature=0.7, top_p=0.9, pad_token_id=tok.pad_token_id or tok.eos_token_id)`,
    'print("<<REPLY>>" + tok.decode(out[0][ids.shape[-1]:], skip_special_tokens=True).strip() + "<<END>>")',
  ].join("\n");
}

/** The reply a try run printed, or null when it didn't get that far. */
export function readReply(stdout: string): string | null {
  const m = /<<REPLY>>([\s\S]*?)<<END>>/.exec(stdout);
  return m ? m[1]!.trim() : null;
}

/**
 * Lists the lab (run with python3 in a server sandbox that mounts it): every model it recognises,
 * a folder holding one is not entered again; other top-level folders are listed as folders. Prints
 * one JSON list. Hidden files and checkpoint-* folders inside a model are skipped.
 */
export const SCAN_LAB = String.raw`
import json, os, datetime
ROOT = os.environ.get("BJ_LAB", "/lab")
EXT = {".gguf": "gguf", ".onnx": "onnx", ".joblib": "sklearn", ".pkl": "sklearn", ".pt": "pytorch", ".pth": "pytorch", ".keras": "keras", ".h5": "keras"}
out = []
def size_of(p):
    if os.path.isfile(p):
        return os.path.getsize(p)
    n = 0
    for d, _, fs in os.walk(p):
        for f in fs:
            try: n += os.path.getsize(os.path.join(d, f))
            except OSError: pass
    return n
def when(p):
    return datetime.datetime.fromtimestamp(os.path.getmtime(p), datetime.timezone.utc).isoformat()
def model_dir(p):
    names = set(os.listdir(p))
    if "adapter_config.json" in names:
        base = ""
        try: base = json.load(open(os.path.join(p, "adapter_config.json"))).get("base_model_name_or_path") or ""
        except Exception: pass
        return {"kind": "lora", "base": base, "generates": True}
    if "modules.json" in names and "config_sentence_transformers.json" in names:
        return {"kind": "sentence-transformers"}
    if "config.json" in names and any(n.endswith((".safetensors", ".bin")) for n in names):
        arch = ""
        try: arch = (json.load(open(os.path.join(p, "config.json"))).get("architectures") or [""])[0]
        except Exception: pass
        return {"kind": "transformers", "base": arch, "generates": arch.endswith("ForCausalLM") or arch.endswith("LMHeadModel")}
    return None
def walk(p, rel, depth):
    for name in sorted(os.listdir(p)):
        if name.startswith(".") or len(out) >= 300: continue
        full, r = os.path.join(p, name), (rel + "/" + name if rel else name)
        if os.path.isdir(full):
            m = model_dir(full)
            if m:
                out.append({"path": r, "size": size_of(full), "modified": when(full), **m})
            elif depth < 3 and not name.startswith("checkpoint-"):
                before = len(out)
                walk(full, r, depth + 1)
                if depth == 0 and len(out) == before:
                    out.append({"path": r, "kind": "folder", "size": size_of(full), "modified": when(full)})
        else:
            kind = EXT.get(os.path.splitext(name)[1].lower())
            if kind: out.append({"path": r, "kind": kind, "size": os.path.getsize(full), "modified": when(full)})
if os.path.isdir(ROOT): walk(ROOT, "", 0)
print(json.dumps(out))
`;

/**
 * Serves one lab path on port 8000 under /<token>/ only, for the download link (a sandbox tunnel);
 * anything else is 404. A file is sent as is; a folder is zipped while it is sent (no copy on disk, so
 * any size starts at once). The name after the token is the page's hint and doesn't matter: the
 * attachment is named here from what the path really is. BJ_PATH and BJ_TOKEN come from the server.
 */
export const SERVE_FILE = String.raw`
import http.server, os, shutil, zipfile
root = os.environ.get("BJ_LAB", "/lab")
src = os.path.join(root, os.environ["BJ_PATH"])
token = os.environ["BJ_TOKEN"]
name = os.path.basename(src.rstrip("/"))
folder = os.path.isdir(src)
class Out:
    """A write-only stream for zipfile (no seeking: it writes data descriptors instead)."""
    def __init__(self, w): self.w, self.n = w, 0
    def write(self, b): self.w.write(b); self.n += len(b); return len(b)
    def tell(self): return self.n
    def flush(self): self.w.flush()
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    def do_GET(self):
        if not self.path.startswith("/" + token + "/") or not os.path.exists(src):
            self.send_response(404); self.end_headers(); return
        self.send_response(200)
        self.send_header("Content-Type", "application/zip" if folder else "application/octet-stream")
        self.send_header("Content-Disposition", 'attachment; filename="' + name + ('.zip"' if folder else '"'))
        if not folder:
            self.send_header("Content-Length", str(os.path.getsize(src)))
        self.end_headers()
        if folder:
            with zipfile.ZipFile(Out(self.wfile), "w", zipfile.ZIP_STORED, allowZip64=True) as z:
                for d, _, fs in os.walk(src):
                    for f in sorted(fs):
                        full = os.path.join(d, f)
                        with open(full, "rb") as i, z.open(zipfile.ZipInfo.from_file(full, os.path.relpath(full, os.path.dirname(src))), "w", force_zip64=True) as o:
                            shutil.copyfileobj(i, o, 1 << 20)
        else:
            with open(src, "rb") as f: shutil.copyfileobj(f, self.wfile, 1 << 20)
    def log_message(self, *a): pass
print("READY " + name, flush=True)
http.server.ThreadingHTTPServer(("0.0.0.0", 8000), H).serve_forever()
`;

// ------------------------------------------------------------------ Push to Hugging Face

/** A repo name on Hugging Face (the part after "user/"): letters, digits, . _ - ; not starting with . or -; up to 96. */
export function validRepoName(n: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(n) && !n.includes("..") && !n.endsWith(".git");
}

/** A model's name as a repo name: what can't be in one becomes "-" (the user can change it before pushing). */
export function repoNameFor(path: string): string {
  const n = nameOf(path).replace(/\.(joblib|pkl|pt|pth|keras|h5|onnx|gguf)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").replace(/\.\.+/g, ".").slice(0, 96);
  return validRepoName(n) ? n : "model";
}

/** Hugging Face's library tag for a kind (what the Hub shows and the code it offers), when it has one. */
const HUB_LIBRARY: Partial<Record<ModelKind, string>> = { lora: "peft", transformers: "transformers", "sentence-transformers": "sentence-transformers", sklearn: "sklearn", keras: "keras", onnx: "onnx" };

/** The lines that load `e` from its Hugging Face repo ({{REPO}} stands for "user/name"). */
export function hubCode(e: Pick<LabEntry, "path" | "kind" | "generates">): string {
  const file = JSON.stringify(nameOf(e.path));
  const get = `from huggingface_hub import hf_hub_download\npath = hf_hub_download("{{REPO}}", ${file})\n`;
  switch (e.kind) {
    case "lora":
      return `from peft import AutoPeftModelForCausalLM\nmodel = AutoPeftModelForCausalLM.from_pretrained("{{REPO}}")`;
    case "transformers":
      return e.generates ? `from transformers import AutoModelForCausalLM, AutoTokenizer\nmodel = AutoModelForCausalLM.from_pretrained("{{REPO}}")\ntokenizer = AutoTokenizer.from_pretrained("{{REPO}}")` : `from transformers import AutoModel\nmodel = AutoModel.from_pretrained("{{REPO}}")`;
    case "sentence-transformers":
      return `from sentence_transformers import SentenceTransformer\nmodel = SentenceTransformer("{{REPO}}")`;
    case "sklearn":
      return `${get}import joblib\nmodel = joblib.load(path)`;
    case "pytorch":
      return `${get}import torch\nstate = torch.load(path, map_location="cpu")`;
    case "keras":
      return `${get}import keras\nmodel = keras.models.load_model(path)`;
    case "onnx":
      return `${get}import onnxruntime as ort\nsession = ort.InferenceSession(path)`;
    case "gguf":
      return `# Ollama\nollama run hf.co/{{REPO}}\n# llama.cpp\nllama-cli -hf {{REPO}}`;
    default:
      return `from huggingface_hub import snapshot_download\nfolder = snapshot_download("{{REPO}}")`;
  }
}

/** The model card (README.md) a push adds when the model has none: its library and base model for the Hub, and how to load it. */
export function modelCard(e: Pick<LabEntry, "path" | "kind" | "base" | "generates">): string {
  const meta = [HUB_LIBRARY[e.kind] && `library_name: ${HUB_LIBRARY[e.kind]}`, e.kind === "lora" && e.base && `base_model: ${e.base}`].filter(Boolean);
  const head = meta.length ? `---\n${meta.join("\n")}\n---\n\n` : "";
  const lang = e.kind === "gguf" ? "sh" : "python";
  return `${head}# ${nameOf(e.path)}\n\n${KIND_LABEL[e.kind]}${e.kind === "lora" && e.base ? ` for ${e.base}` : ""}, uploaded from Benchjot.\n\n## Use it\n\n\`\`\`${lang}\n${hubCode(e)}\n\`\`\`\n`;
}

/**
 * Pushes one lab path to a new (or existing) model repo of the user's on Hugging Face, run with python
 * in a server sandbox that mounts the lab: BJ_PATH, BJ_REPO (the name), BJ_PRIVATE ("1"), BJ_CARD (the
 * model card, added when the model has no README.md) and HF_TOKEN come from the server, never as code.
 * Prints <<PUSHED>>{repo, url}<<END>>, or <<PUSH_FAILED>>{status, message}<<END>>.
 */
export const PUSH_CODE = String.raw`
import json, os
from huggingface_hub import HfApi
from huggingface_hub.utils import HfHubHTTPError
api = HfApi(token=os.environ["HF_TOKEN"])
src = os.path.join(os.environ["BJ_LAB"], os.environ["BJ_PATH"])
card = os.environ["BJ_CARD"]
try:
    repo = api.whoami()["name"] + "/" + os.environ["BJ_REPO"]
    api.create_repo(repo, repo_type="model", private=os.environ.get("BJ_PRIVATE") == "1", exist_ok=True)
    message = "Upload " + os.path.basename(src) + " from Benchjot"
    has_card = os.path.isdir(src) and os.path.exists(os.path.join(src, "README.md"))
    if not has_card:
        api.upload_file(path_or_fileobj=card.replace("{{REPO}}", repo).encode(), path_in_repo="README.md", repo_id=repo, commit_message="Add model card")
    if os.path.isdir(src):
        api.upload_folder(folder_path=src, repo_id=repo, commit_message=message, ignore_patterns=["checkpoint-*", "checkpoint-*/**", ".*", "**/.*"])
    else:
        api.upload_file(path_or_fileobj=src, path_in_repo=os.path.basename(src), repo_id=repo, commit_message=message)
    print("<<PUSHED>>" + json.dumps({"repo": repo, "url": "https://huggingface.co/" + repo}) + "<<END>>")
except HfHubHTTPError as e:
    status = e.response.status_code if getattr(e, "response", None) is not None else 0
    print("<<PUSH_FAILED>>" + json.dumps({"status": status, "message": str(e).splitlines()[0][:300]}) + "<<END>>")
`;

/** What a push printed: where it went, or Hugging Face's refusal; null when it didn't get that far. */
export function readPush(stdout: string): { repo: string; url: string } | { status: number; message: string } | null {
  const m = /<<(PUSHED|PUSH_FAILED)>>([\s\S]*?)<<END>>/.exec(stdout);
  if (!m) return null;
  try {
    const o = JSON.parse(m[2]!) as Record<string, unknown>;
    if (m[1] === "PUSHED" && typeof o.repo === "string" && typeof o.url === "string" && o.url.startsWith("https://huggingface.co/")) return { repo: o.repo, url: o.url };
    if (m[1] === "PUSH_FAILED") return { status: typeof o.status === "number" ? o.status : 0, message: typeof o.message === "string" ? o.message : "" };
  } catch {
    // not JSON: as if it didn't get that far
  }
  return null;
}

// ------------------------------------------------------------------ Find and get models (Hugging Face)

/** A model on Hugging Face, as Find models lists it. */
export interface FoundModel {
  /** "owner/name". */
  id: string;
  /** What it does (Hugging Face's pipeline tag): "text-generation", "image-classification", … */
  task: string | null;
  /** Its library: "transformers", "sentence-transformers", "diffusers", … */
  library: string | null;
  /** Parameters (from its safetensors), when known. */
  params: number | null;
  downloads: number;
  likes: number;
  /** Access must be requested on Hugging Face first (and Hugging Face connected here). */
  gated: boolean;
  /** Last change, ISO time. */
  modified: string | null;
}

/** Hugging Face's own tasks people search by (pipeline tags), for the task filter. */
export const MODEL_TASKS = [
  "text-generation",
  "text-classification",
  "token-classification",
  "question-answering",
  "summarization",
  "translation",
  "feature-extraction",
  "sentence-similarity",
  "fill-mask",
  "image-classification",
  "object-detection",
  "image-segmentation",
  "text-to-image",
  "image-to-text",
  "automatic-speech-recognition",
  "text-to-speech",
  "time-series-forecasting",
  "tabular-classification",
] as const;

/** A task as people read it: "text-generation" is "Text generation". */
export const taskName = (t: string) => t.charAt(0).toUpperCase() + t.slice(1).replace(/-/g, " ");

/** A parameter count as people say it: 751M, 1.7B, 14B. */
export function formatParams(n: number | null): string | null {
  if (!n || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, "")}B`;
  if (n >= 1e6) return `${Math.round(n / 1e6)}M`;
  return `${Math.round(n / 1e3)}K`;
}

/** A Hugging Face model id: owner/name, letters, digits, . _ - only. */
export const validModelId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(id) && !id.includes("..");

/** Where a got model goes in the lab: models/<name> (its name after the owner). */
export const gotPath = (id: string) => `models/${id.slice(id.indexOf("/") + 1)}`;

/** The lines that load a Hugging Face model straight from the Hub in a server cell (no copy in the lab). */
export function hubLoad(m: Pick<FoundModel, "id" | "task" | "library">): string {
  const id = JSON.stringify(m.id);
  if (m.library === "sentence-transformers") return `from sentence_transformers import SentenceTransformer\nmodel = SentenceTransformer(${id})`;
  if (m.library === "diffusers") return `from diffusers import DiffusionPipeline\npipe = DiffusionPipeline.from_pretrained(${id})`;
  if (m.task === "text-generation") return `from transformers import AutoModelForCausalLM, AutoTokenizer\nmodel = AutoModelForCausalLM.from_pretrained(${id})\ntokenizer = AutoTokenizer.from_pretrained(${id})`;
  if (m.task) return `from transformers import pipeline\npipe = pipeline(${JSON.stringify(m.task)}, model=${id})`;
  return `from huggingface_hub import snapshot_download\nfolder = snapshot_download(${id})`;
}

/** The most a Get may copy into the lab (larger models: load them from the Hub in a cell). */
export const GET_MAX_BYTES = 15 * 1024 ** 3;

/**
 * Copies a Hugging Face model into the lab (models/<name>), run with python in a server sandbox that
 * mounts the lab: BJ_REPO (the id) and HF_TOKEN (for gated and private models) from the server. One
 * set of weights only: safetensors when there are any (other weight formats, ONNX, GGUF and originals
 * skipped). Prints <<GOT>>{path, bytes}<<END>> or <<GET_FAILED>>{status, message}<<END>>.
 */
export const GET_CODE = String.raw`
import json, os
from huggingface_hub import HfApi, snapshot_download
from huggingface_hub.utils import HfHubHTTPError
repo = os.environ["BJ_REPO"]
token = os.environ.get("HF_TOKEN") or None
rel = "models/" + repo.split("/", 1)[1]
dest = os.path.join(os.environ["BJ_LAB"], rel)
MAX = int(os.environ["BJ_MAX_BYTES"])
try:
    info = HfApi(token=token).model_info(repo, files_metadata=True)
    names = [(s.rfilename, s.size or 0) for s in info.siblings or []]
    has_st = any(n.endswith(".safetensors") for n, _ in names)
    skip = ["*.msgpack", "*.h5", "*.ot", "*.tflite", "original/*", "onnx/*", "openvino/*", "coreml/*"]
    if has_st:
        skip += ["*.bin", "*.pt", "*.pth", "*.ckpt", "*.gguf"]
    import fnmatch
    kept = [(n, b) for n, b in names if not any(fnmatch.fnmatch(n, p) for p in skip)]
    total = sum(b for _, b in kept)
    if total > MAX:
        print("<<GET_FAILED>>" + json.dumps({"status": 413, "message": str(round(total / 1e9, 1)) + " GB"}) + "<<END>>")
    else:
        snapshot_download(repo, local_dir=dest, token=token, ignore_patterns=skip)
        os.sync()
        print("<<GOT>>" + json.dumps({"path": rel, "bytes": total}) + "<<END>>")
except HfHubHTTPError as e:
    status = e.response.status_code if getattr(e, "response", None) is not None else 0
    print("<<GET_FAILED>>" + json.dumps({"status": status, "message": str(e).splitlines()[0][:300]}) + "<<END>>")
`;

/** What a Get printed: where the model went, or why not; null when it didn't get that far. */
export function readGot(stdout: string): { path: string; bytes: number } | { status: number; message: string } | null {
  const m = /<<(GOT|GET_FAILED)>>([\s\S]*?)<<END>>/.exec(stdout);
  if (!m) return null;
  try {
    const o = JSON.parse(m[2]!) as Record<string, unknown>;
    if (m[1] === "GOT" && typeof o.path === "string" && validLabPath(o.path)) return { path: o.path, bytes: typeof o.bytes === "number" ? o.bytes : 0 };
    if (m[1] === "GET_FAILED") return { status: typeof o.status === "number" ? o.status : 0, message: typeof o.message === "string" ? o.message : "" };
  } catch {
    // not JSON: as if it didn't get that far
  }
  return null;
}

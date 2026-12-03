#!/usr/bin/env node
// The Advanced Lab's end-to-end check on the real server (Modal), in the server's own image:
//   1. a fresh run fine-tunes a tiny language model with LoRA (peft) and saves the adapter to lab
//      storage (a version-2 volume mounted at /lab, as every user's is);
//   2. a second, separate run loads the saved model from /lab and generates text with it.
// So a model trained in one cell can be kept, and tested and used in another. It also imports the rest
// of the fine-tuning stack (trl, bitsandbytes, accelerate, evaluate, sentence-transformers).
// CPU only (a tiny model), a few minutes, its own volume (bj-lab-selftest), never a user's.
//
//   MODAL_TOKEN_ID=ak-... MODAL_TOKEN_SECRET=as-... node scripts/lab-selftest.mjs
//
// With --on-vercel (after modal-image in postbuild) it runs only on a Vercel production build whose
// commit message asks for it ("[lab-test]"), and never fails the deploy: the result is in the build log.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { layers, shouldBuildOnVercel } from "./modal-image.mjs";

const spec = JSON.parse(readFileSync(new URL("../src/lib/run/python-image.json", import.meta.url), "utf8"));
const APP_NAME = "benchjot-runs";
const VOLUME = "bj-lab-selftest";
const MODEL = "sshleifer/tiny-gpt2";

/** Step 1: train a LoRA adapter for a few steps and save it to /lab; prints the losses. */
export const TRAIN = `
import importlib, json, os, torch
for name in ["trl", "accelerate", "evaluate", "sentence_transformers", "bitsandbytes"]:
    try:
        importlib.import_module(name); print("import ok:", name)
    except Exception as e:
        print("import FAILED:", name, type(e).__name__, str(e)[:200])
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import LoraConfig, get_peft_model
torch.manual_seed(0)
tok = AutoTokenizer.from_pretrained("${MODEL}")
base = AutoModelForCausalLM.from_pretrained("${MODEL}")
model = get_peft_model(base, LoraConfig(r=4, lora_alpha=8, target_modules=["c_attn"], task_type="CAUSAL_LM"))
text = "Benchjot keeps every run. " * 8
batch = tok(text, return_tensors="pt")
opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=5e-2)
losses = []
for step in range(30):
    out = model(**batch, labels=batch["input_ids"])
    out.loss.backward(); opt.step(); opt.zero_grad(); losses.append(round(out.loss.item(), 4))
out_dir = os.path.join(os.environ.get("BJ_LAB", "/lab"), "models", "selftest")
model.save_pretrained(out_dir); tok.save_pretrained(out_dir)
os.sync()
print("LOSSES", json.dumps({"first": losses[0], "last": losses[-1]}))
print("SAVED", sorted(os.listdir(out_dir)))
`;

/** Step 2: in a new run, load the base model with the saved adapter from /lab and generate. */
export const USE = `
import os, torch
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import PeftModel
d = os.path.join(os.environ.get("BJ_LAB", "/lab"), "models", "selftest")
print("FOUND", sorted(os.listdir(d)))
tok = AutoTokenizer.from_pretrained(d)
model = PeftModel.from_pretrained(AutoModelForCausalLM.from_pretrained("${MODEL}"), d)
merged = model.merge_and_unload()
ids = tok("Benchjot keeps", return_tensors="pt")
out = merged.generate(**ids, max_new_tokens=8, do_sample=False, pad_token_id=tok.eos_token_id)
print("GENERATED", repr(tok.decode(out[0])))
print("LAB_SELFTEST_OK")
`;

async function run(m, app, image, volume, code, label) {
  const sb = await m.sandboxes.create(app, image, { volumes: { "/lab": volume }, env: { BJ_LAB: "/lab", HF_HUB_DISABLE_TELEMETRY: "1" }, timeoutMs: 15 * 60 * 1000, cpu: 2, memoryMiB: 4096 });
  try {
    const p = await sb.exec(["python", "-c", code]);
    const [out, err, code_] = await Promise.all([p.stdout.readText(), p.stderr.readText(), p.wait()]);
    // A version-2 volume is written through before the sandbox goes, so the next run sees the files.
    await (await sb.exec(["sync", "/lab"])).wait().catch(() => {});
    console.log(`lab-selftest ${label}: exit ${code_}\n${out.trim()}${code_ ? `\n${err.trim().slice(-2000)}` : ""}`);
    return { ok: code_ === 0, out };
  } finally {
    await sb.terminate().catch(() => {});
  }
}

export async function selftest({ tokenId, tokenSecret }) {
  const { ModalClient } = await import("modal");
  const m = new ModalClient({ tokenId, tokenSecret });
  const app = await m.apps.fromName(APP_NAME, { createIfMissing: true });
  const image = layers(spec).reduce((img, layer) => img.dockerfileCommands(layer), m.images.fromRegistry(spec.base));
  const volume = await m.volumes.fromName(VOLUME, { createIfMissing: true, version: 2 });
  const trained = await run(m, app, image, volume, TRAIN, "1/2 train and save");
  if (!trained.ok) return false;
  const used = await run(m, app, image, volume, USE, "2/2 load and generate");
  return used.ok && used.out.includes("LAB_SELFTEST_OK");
}

/** Whether this Vercel build should run it: a production build with tokens whose commit asks for it. */
export function shouldRunOnVercel(env) {
  const b = shouldBuildOnVercel(env);
  if (!b.build) return b;
  if (!(env.VERCEL_GIT_COMMIT_MESSAGE ?? "").includes("[lab-test]")) return { build: false, why: "the commit message doesn't ask for it ([lab-test])" };
  return { build: true, why: "" };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const onVercel = process.argv[2] === "--on-vercel";
  const gate = onVercel ? shouldRunOnVercel(process.env) : { build: true, why: "" };
  if (!gate.build) {
    console.log(`lab-selftest: skipped, ${gate.why}`);
  } else {
    try {
      const cap = onVercel ? 12 * 60_000 : 60 * 60_000;
      const ok = await Promise.race([selftest({ tokenId: process.env.MODAL_TOKEN_ID, tokenSecret: process.env.MODAL_TOKEN_SECRET }), new Promise((_, no) => setTimeout(() => no(new Error(`didn't finish within ${cap / 60_000} min (the image may still be building)`)), cap).unref())]);
      console.log(ok ? "lab-selftest: PASSED, a model trained in one run was saved to /lab, then loaded and used in another" : "lab-selftest: FAILED (see above)");
      if (!ok && !onVercel) process.exit(1);
    } catch (e) {
      console.warn("lab-selftest: WARNING, it couldn't run", e);
      if (!onVercel) process.exit(1);
    }
  }
  process.exit(0);
}

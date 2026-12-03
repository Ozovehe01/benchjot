// POST /api/lab/push — Push to Hugging Face: uploads one model from the caller's lab to a model repo of
// theirs (a new one by default, private unless they choose), with a model card that says how to load
// it. A server run (PUSH_CODE in lib/lab/models.ts) does it with their Hugging Face token, which can
// create repos and write only to those Benchjot created (contribute-repos). On the CPU, no GPU run
// counted; limited per hour (lab_take) since each holds a machine for up to five minutes.
import { NextResponse } from "next/server";
import { z } from "zod";
import { modelCard, PUSH_CODE, readPush, validLabPath, validRepoName, type ModelKind } from "@/lib/lab/models";
import { SYNC_MAX_TIMEOUT_SEC, type Directives } from "@/lib/run/server-languages";
import { appOrigin } from "@/lib/server/background-runs";
import { hfRunToken } from "@/lib/server/hf-grant";
import { takeLab } from "@/lib/server/lab-limits";
import { runAndWait } from "@/lib/server/sandbox";
import { apiError, readBody, requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 300;

const KINDS = ["lora", "transformers", "sentence-transformers", "gguf", "onnx", "sklearn", "pytorch", "keras", "folder"] as const satisfies readonly ModelKind[];
const body = z.object({
  path: z.string().refine(validLabPath, "Not a path in your lab"),
  kind: z.enum(KINDS),
  base: z.string().max(200).regex(/^[A-Za-z0-9._\/-]*$/).optional(),
  generates: z.boolean().optional(),
  repo: z.string().refine(validRepoName, "Use letters, digits, - _ and . for the name (up to 96)."),
  private: z.boolean().default(true),
});

/** The route's own words to show, and what the screen can offer with them ("hf": Connect Hugging Face). */
const notice = (status: number, error: string, offer?: "hf") => NextResponse.json({ error, code: "notice", ...(offer ? { offer } : {}) }, { status });

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const input = await readBody(request, (v) => body.safeParse(v));
  if (input instanceof NextResponse) return input;
  const token = await hfRunToken(session, appOrigin(request));
  if (!token) return notice(409, "Connect Hugging Face first.", "hf");
  const limited = await takeLab(session, "push");
  if (limited) return limited;

  const d: Directives = { packages: [], gpu: null, gpuChoice: "cell", timeoutSec: SYNC_MAX_TIMEOUT_SEC, timeoutSet: true, network: "datasets", auto: [] };
  const env = { HF_TOKEN: token, HF_HUB_DISABLE_TELEMETRY: "1", BJ_PATH: input.path, BJ_REPO: input.repo, BJ_PRIVATE: input.private ? "1" : "0", BJ_CARD: modelCard(input) };
  try {
    const r = await runAndWait("python", PUSH_CODE, d, request.signal, env, session.userId);
    const pushed = readPush(r.stdout);
    if (pushed && "url" in pushed) return NextResponse.json(pushed);
    if (pushed && (pushed.status === 401 || pushed.status === 403)) {
      return notice(403, `Hugging Face refused. Reconnect it to allow pushes, or pick a name other than an existing repo of yours.`, "hf");
    }
    if (pushed) return notice(502, `Hugging Face refused${pushed.message ? `: ${pushed.message}` : "."}`);
    if (r.outcome === "timeout") return notice(504, "Timed out after 5 minutes. Push large models from a server cell with huggingface_hub.");
    console.error("lab push ended without a result", r.stderr.slice(-1500));
    return notice(502, "Push failed. Try again.");
  } catch (e) {
    console.error("lab push failed", e);
    return apiError("server", 502, "run_server");
  }
}

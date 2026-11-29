// POST /api/lab/get {repo} — Get: copies a Hugging Face model into the caller's lab (models/<name>),
// one set of weights, so cells load it from /lab and the Models page can try, download or push it.
// A server run (GET_CODE in lib/lab/models.ts) on the CPU, with the caller's Hugging Face token for
// gated and private models; up to 15 GB; limited per hour (lab_take 'get').
import { NextResponse } from "next/server";
import { z } from "zod";
import { GET_CODE, GET_MAX_BYTES, readGot, validModelId } from "@/lib/lab/models";
import { SYNC_MAX_TIMEOUT_SEC, type Directives } from "@/lib/run/server-languages";
import { appOrigin } from "@/lib/server/background-runs";
import { hfRunToken } from "@/lib/server/hf-grant";
import { takeLab } from "@/lib/server/lab-limits";
import { runAndWait } from "@/lib/server/sandbox";
import { apiError, readBody, requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 300;

const body = z.object({ repo: z.string().refine(validModelId, "Not a Hugging Face model id (owner/name).") });
const notice = (status: number, error: string, offer?: "hf") => NextResponse.json({ error, code: "notice", ...(offer ? { offer } : {}) }, { status });

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const input = await readBody(request, (v) => body.safeParse(v));
  if (input instanceof NextResponse) return input;
  const limited = await takeLab(session, "get");
  if (limited) return limited;
  const token = await hfRunToken(session, appOrigin(request));
  const d: Directives = { packages: [], gpu: null, gpuChoice: "cell", timeoutSec: SYNC_MAX_TIMEOUT_SEC, timeoutSet: true, network: "datasets", auto: [] };
  const env = { HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_ENABLE_HF_TRANSFER: "0", BJ_REPO: input.repo, BJ_MAX_BYTES: String(GET_MAX_BYTES), ...(token ? { HF_TOKEN: token } : {}) };
  try {
    const r = await runAndWait("python", GET_CODE, d, request.signal, env, session.userId);
    const got = readGot(r.stdout);
    if (got && "path" in got) return NextResponse.json(got);
    if (got?.status === 413) return notice(413, `Too large to copy here (${got.message}). Load it in a server cell from the Hub instead.`);
    if (got && (got.status === 401 || got.status === 403)) return notice(403, token ? "Gated: request access on its Hugging Face page, then try again." : "Gated: connect Hugging Face, and request access on its page.", token ? undefined : "hf");
    if (got?.status === 404) return notice(404, "No such model on Hugging Face.");
    if (got) return notice(502, `Hugging Face refused${got.message ? `: ${got.message}` : "."}`);
    if (r.outcome === "timeout") return notice(504, "Timed out after 5 minutes. Load it in a server cell from the Hub instead.");
    console.error("lab get ended without a result", r.stderr.slice(-1500));
    return notice(502, "Get failed. Try again.");
  } catch (e) {
    console.error("lab get failed", e);
    return apiError("server", 502, "run_server");
  }
}

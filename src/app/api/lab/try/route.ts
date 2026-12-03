// POST /api/lab/try — try a text-generation model from the caller's lab with a prompt: a server run
// (tryCode in lib/lab/models.ts) loads it from /lab and generates a reply. On a GPU (a T4, counted as
// one of the day's GPU runs) or on the CPU for small models. The prompt reaches the code as an
// environment variable, never as code.
import { NextResponse } from "next/server";
import { z } from "zod";
import { readReply, tryCode, validLabPath } from "@/lib/lab/models";
import { SYNC_MAX_TIMEOUT_SEC, type Directives } from "@/lib/run/server-languages";
import { refundGpuRun, runEnv, takeGpuRun } from "@/lib/server/run-prep";
import { runAndWait } from "@/lib/server/sandbox";
import { apiError, readBody, requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 300;

const body = z.object({
  path: z.string().refine(validLabPath, "Not a path in your lab"),
  kind: z.enum(["lora", "transformers"]),
  base: z.string().max(200).regex(/^[A-Za-z0-9._\/-]*$/).optional(),
  prompt: z.string().trim().min(1, "Write a prompt first").max(4000),
  gpu: z.boolean().default(true),
});

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const input = await readBody(request, (v) => body.safeParse(v));
  if (input instanceof NextResponse) return input;
  const d: Directives = { packages: [], gpu: input.gpu ? "T4" : null, gpuChoice: "cell", timeoutSec: SYNC_MAX_TIMEOUT_SEC, timeoutSet: true, network: "datasets", auto: [] };
  const limited = await takeGpuRun(session, d);
  if (limited) return limited;
  const code = tryCode(input);
  try {
    const env = { ...(await runEnv(session, request, code)), BJ_PROMPT: input.prompt };
    const r = await runAndWait("python", code, d, request.signal, env, session.userId);
    const reply = readReply(r.stdout);
    return NextResponse.json({ reply, ms: r.ms, error: reply === null ? (r.stderr || r.stdout).slice(-2000) : null });
  } catch (e) {
    await refundGpuRun(session, d);
    console.error("lab try failed", e);
    return apiError("server", 502, "run_server");
  }
}

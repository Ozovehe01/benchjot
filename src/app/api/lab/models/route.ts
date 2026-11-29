// GET /api/lab/models?q=qwen&task=text-generation — Find models: Hugging Face's public models, most
// downloaded first, with task, size and whether they're gated (lib/server/model-search.ts).
import { NextResponse } from "next/server";
import { MODEL_TASKS, searchModels } from "@/lib/server/model-search";
import { jsonError, requireSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").slice(0, 100);
  const task = url.searchParams.get("task");
  if (task && !(MODEL_TASKS as readonly string[]).includes(task)) return jsonError(400, "Not a task Hugging Face lists.");
  try {
    return NextResponse.json({ models: await searchModels(q, task) });
  } catch (e) {
    console.error("model search failed", e);
    return jsonError(502, "Hugging Face didn’t answer. Try again.");
  }
}

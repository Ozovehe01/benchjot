// GET /api/lab — what the caller's lab storage holds (the Models library): every model it recognises
// (SCAN_LAB in lib/lab/models.ts), read in a small CPU sandbox that mounts only the caller's own lab.
import { NextResponse } from "next/server";
import { SCAN_LAB } from "@/lib/lab/models";
import { listLab } from "@/lib/server/sandbox";
import { takeLab } from "@/lib/server/lab-limits";
import { apiError, requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 90;

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const limited = await takeLab(session, "list");
  if (limited) return limited;
  try {
    return NextResponse.json({ entries: await listLab(session.userId, SCAN_LAB) });
  } catch (e) {
    console.error("lab list failed", e);
    return apiError("server", 502, "run_server");
  }
}

// POST /api/lab/download — a short-lived private link to one model or file in the caller's lab: a
// sandbox serves just that path at an unguessable address for 30 minutes (a folder is zipped as it is
// sent, so a model of any size starts at once and never fills the machine's disk). Large files (GBs)
// come straight from the lab, not through the app. Limited per hour (lab_take): each link holds a machine.
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { SERVE_FILE, validLabPath } from "@/lib/lab/models";
import { takeLab } from "@/lib/server/lab-limits";
import { labDownload } from "@/lib/server/sandbox";
import { apiError, jsonError, readBody, requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 120;

// `kind` is what the page listed it as; the link's name is only a hint (the server names the file it
// actually sends: a folder as <name>.zip), so a wrong kind can't break the download.
const FOLDER_KINDS = ["lora", "transformers", "sentence-transformers", "folder"] as const;
const body = z.object({ path: z.string().refine(validLabPath, "Not a path in your lab"), kind: z.string().max(40) });

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const input = await readBody(request, (v) => body.safeParse(v));
  if (input instanceof NextResponse) return input;
  const limited = await takeLab(session, "download");
  if (limited) return limited;
  const base = input.path.split("/").at(-1)!;
  const fileName = (FOLDER_KINDS as readonly string[]).includes(input.kind) ? `${base}.zip` : base;
  try {
    const url = await labDownload(session.userId, input.path, fileName, SERVE_FILE, randomBytes(24).toString("hex"));
    return url ? NextResponse.json({ url, minutes: 30 }) : jsonError(502, "The download couldn't be prepared. Try again.");
  } catch (e) {
    console.error("lab download failed", e);
    return apiError("server", 502, "run_server");
  }
}

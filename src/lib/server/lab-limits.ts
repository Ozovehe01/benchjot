// Server-side only: the Models library's limits per user (public.lab_take, migration
// 20261129020000_lab_limits.sql). Listing starts a small machine; a download keeps one serving its
// link for up to 30 minutes; a push to Hugging Face holds one up to five; so each is limited per rolling
// hour. Fails closed.
import { NextResponse } from "next/server";
import { waitText } from "@/lib/ui/user-message";
import { apiError, jsonError, type Session } from "./session";

export const LAB_LIMITS = { list: 60, download: 10, push: 20, get: 20, fetch: 30 } as const;

/** null when the caller may go on; else the answer to send (too many this hour, or the check failed). */
export async function takeLab(session: Pick<Session, "db">, action: keyof typeof LAB_LIMITS): Promise<NextResponse | null> {
  const perHour = LAB_LIMITS[action];
  const { data: wait, error } = await Promise.resolve(session.db.rpc("lab_take", { action, per_hour: perHour })).catch((e: unknown) => ({ data: null, error: e }));
  if (error || typeof wait !== "number" || !Number.isFinite(wait)) {
    console.error("lab_take failed", error ?? `unexpected answer: ${JSON.stringify(wait)}`);
    return apiError("server", 503, "run_server");
  }
  if (wait <= 0) return null;
  const what = action === "download" ? "downloads" : action === "push" ? "pushes" : action === "get" ? "gets" : action === "fetch" ? "fetches" : "refreshes";
  return jsonError(429, `Limit reached: ${perHour} ${what} an hour. Try again in ${waitText(wait)}.`, wait);
}

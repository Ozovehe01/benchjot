// The AI allowance as the user sees it: the line under the Assistant's composer. Pure.
import { AI } from "@/config/app";

/** The day's limit that really applies: the app's own, or a larger one given to this account. */
export function aiPerDay(extra?: number | null): number {
  return Math.max(AI.perDay, typeof extra === "number" && extra > 0 ? extra : 0);
}

/** The line under the composer: what's left of the day's AI requests (Benchjot's own count). */
export function aiUsedText(used: number, perDay: number = AI.perDay): string {
  // A count past the known limit means a larger allowance this client can't see: say what's used, not "0 left".
  if (used > perDay) return `${used} AI requests used today`;
  return `${perDay - used} of ${perDay} AI requests left today`;
}

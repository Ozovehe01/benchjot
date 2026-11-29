// The pages visited in this tab, in order, so a back link can go where the user came from (and say
// where that is) instead of always to the page's parent. Kept in sessionStorage: per tab, gone when
// the tab closes. Arriving at the page just before the current one counts as going back (popped), so
// the trail follows the browser's own history for in-app back and forward.

const KEY = "bj:trail";
const MAX = 30;

export type Trail = string[];

/** The trail after visiting `path`: going back to the previous page pops; the same page again is ignored. */
export function visit(trail: Trail, path: string): Trail {
  if (trail.at(-1) === path) return trail;
  if (trail.at(-2) === path) return trail.slice(0, -1);
  return [...trail, path].slice(-MAX);
}

/** The page before the current one, or null when the user arrived here first (a link, a reload, a new tab). */
export const previous = (trail: Trail): string | null => trail.at(-2) ?? null;

/** What a back link to `path` says, for the app's main places; null for others (the caller names them). */
export function placeName(path: string): string | null {
  const p = path.split("?")[0]!;
  if (p === "/") return "All notes";
  const named: Record<string, string> = { "/figures": "Figures", "/data": "Data", "/models": "Models", "/map": "Map", "/settings": "Settings", "/deleted": "Recently deleted" };
  return named[p] ?? null;
}

export function readTrail(): Trail {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function saveTrail(t: Trail): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(t));
  } catch {
    // private mode or storage blocked: back links fall back to each page's parent
  }
}

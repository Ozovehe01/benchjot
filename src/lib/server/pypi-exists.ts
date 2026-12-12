// Which of a run's auto-install candidates are real PyPI projects. An import the image doesn't
// have is either a public package (install it) or the code's own module: a helper file the
// Assistant wrote to /lab (bio_lib.py) and imports. Installing the second kind used to fail the
// image layer, cost its build time, and print "Couldn't install bio_lib" over a run that was fine.
// PyPI's JSON API answers 404 for a name it doesn't have; an unreachable PyPI keeps the name (as before).

const known = new Map<string, boolean>();
const MAX_CACHE = 2000;

async function exists(dist: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<boolean> {
  const key = dist.toLowerCase();
  const hit = known.get(key);
  if (hit !== undefined) return hit;
  try {
    const res = await fetchImpl(`https://pypi.org/pypi/${encodeURIComponent(key)}/json`, { method: "HEAD", signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) return remember(key, false);
    if (res.ok) return remember(key, true);
    return true; // PyPI erred: don't drop a package that may be real
  } catch {
    return true; // unreachable or slow: the same
  }
}

function remember(key: string, v: boolean): boolean {
  if (known.size >= MAX_CACHE) known.clear();
  known.set(key, v);
  return v;
}

/** The candidates PyPI has (order kept), and the ones it doesn't: the code's own modules. */
export async function onPypi(dists: readonly string[], fetchImpl: typeof fetch = fetch, timeoutMs = 2500): Promise<{ keep: string[]; local: string[] }> {
  const found = await Promise.all(dists.map((d) => exists(d, fetchImpl, timeoutMs)));
  return { keep: dists.filter((_, i) => found[i]), local: dists.filter((_, i) => !found[i]) };
}

/** For tests. */
export function forgetPypi(): void {
  known.clear();
}

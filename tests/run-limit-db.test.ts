import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIMITS } from "@/lib/run/server-languages";

// The database must take every limit the app allows: server_runs once held 1 hour while the app
// allowed 6, then a day, and every longer run was refused at start.
describe("server_runs.limit_sec", () => {
  it("allows the app's longest run limit", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    let max: number | null = null;
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = readFileSync(join(dir, f), "utf8");
      for (const m of sql.matchAll(/limit_sec[^\n]*between 1 and (\d+)/g)) max = Number(m[1]);
    }
    expect(max).toBe(LIMITS.timeoutSec.max);
  });
});

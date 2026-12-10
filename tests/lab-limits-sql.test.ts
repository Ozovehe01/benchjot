// The Models library's limits (supabase/migrations/20261129020000_lab_limits.sql) on the real SQL:
// each action is counted per user per rolling hour, apart from the others, and only real actions.
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "./sql/pg";

const A = "9f000000-0000-4000-8000-0000000000f1";
let db: PGlite;
beforeAll(async () => {
  db = await migratedDb();
}, 60_000);

const take = async (tx: Transaction, action: string, perHour: number) => (await tx.query<{ v: number }>("select public.lab_take($1, $2) as v", [action, perHour])).rows[0]!.v;

describe("lab_take", () => {
  it("allows the hour's number of each action, then says how long to wait; actions count apart", async () => {
    await db.transaction(async (tx) => {
      await tx.query("insert into auth.users (id) values ($1)", [A]);
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [A]);
      await tx.exec("set local role authenticated");
      expect(await take(tx, "download", 2)).toBe(0);
      expect(await take(tx, "download", 2)).toBe(0);
      const wait = await take(tx, "download", 2);
      expect(wait).toBeGreaterThan(3500);
      expect(wait).toBeLessThanOrEqual(3600);
      expect(await take(tx, "list", 2)).toBe(0);
      expect(await take(tx, "push", 2)).toBe(0);
      expect(await take(tx, "get", 2)).toBe(0);
      expect(await take(tx, "fetch", 2)).toBe(0);
      await expect(take(tx, "anything", 2)).rejects.toThrow(/Not a lab action/);
      await tx.rollback();
    });
  });
  it("needs a signed-in user", async () => {
    await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      await expect(take(tx, "list", 5)).rejects.toThrow(/Sign in first/);
      await tx.rollback();
    });
  });
});

// Long GPU runs (supabase/migrations/20261129000000_gpu_hours.sql) on the real SQL: a GPU run takes
// one of the day's GPU runs for each hour it may take, all at once or none, and a refund gives the
// whole run back.
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "./sql/pg";

const A = "9f000000-0000-4000-8000-0000000000e1";
let db: PGlite;
beforeAll(async () => {
  db = await migratedDb();
}, 60_000);

async function asA(fn: (tx: Transaction) => Promise<void>) {
  await db.transaction(async (tx) => {
    await tx.query("insert into auth.users (id) values ($1)", [A]);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [A]);
    await tx.exec("set local role authenticated");
    await fn(tx);
    await tx.rollback();
  });
}
const take = async (tx: Transaction, units: number) => (await tx.query<{ v: number }>("select public.run_take(10, $1) as v", [units])).rows[0]!.v;
const used = async (tx: Transaction) => {
  await tx.exec("reset role");
  const n = Number((await tx.query<{ n: string }>("select count(*) as n from private.run_calls where user_id = $1", [A])).rows[0]!.n);
  await tx.exec("set local role authenticated");
  return n;
};

describe("GPU runs counted by the hour", () => {
  it("a 6-hour run takes 6 of the day's 10; one that doesn't fit takes nothing and says when", async () => {
    await asA(async (tx) => {
      expect(await take(tx, 6)).toBe(0);
      expect(await used(tx)).toBe(6);
      expect(await take(tx, 3)).toBe(0);
      expect(await used(tx)).toBe(9);
      const wait = await take(tx, 2);
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(86_400);
      expect(await used(tx)).toBe(9);
      expect(await take(tx, 1)).toBe(0);
      expect(await used(tx)).toBe(10);
    });
  });

  it("the old one-argument run_take still takes one", async () => {
    await asA(async (tx) => {
      expect((await tx.query<{ v: number }>("select public.run_take(10) as v")).rows[0]!.v).toBe(0);
      expect(await used(tx)).toBe(1);
    });
  });

  it("units outside 1 to the day's limit are refused", async () => {
    await asA(async (tx) => {
      await tx.exec("savepoint s");
      await expect(take(tx, 0)).rejects.toThrow(/units must be/);
      await tx.exec("rollback to savepoint s");
      await expect(take(tx, 11)).rejects.toThrow(/units must be/);
    });
  });

  it("a refund gives back the whole latest run, every hour of it, and no earlier run", async () => {
    await db.transaction(async (tx) => {
      await tx.query("insert into auth.users (id) values ($1)", [A]);
      await tx.query("insert into private.server_keys (name, hash) values ('run_refund', encode(extensions.digest($1, 'sha256'), 'hex'))", ["k"]);
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [A]);
      await tx.exec("set local role authenticated");
      expect(await take(tx, 2)).toBe(0);
      expect(await take(tx, 6)).toBe(0);
      expect(await used(tx)).toBe(8);
      expect((await tx.query<{ ok: boolean }>("select public.run_refund($1) as ok", ["k"])).rows[0]!.ok).toBe(true);
      expect(await used(tx)).toBe(2);
      await tx.rollback();
    });
  });
});

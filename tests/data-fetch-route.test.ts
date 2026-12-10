import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/server/session";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "ci-placeholder";
});

const rpc = vi.fn<Session["db"]["rpc"]>();
const upload = vi.fn();
vi.mock("@/lib/server/session", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/session")>();
  return {
    ...real,
    requireSession: async () =>
      ({
        userId: "u1",
        db: { rpc, storage: { from: () => ({ upload }) } as unknown as NonNullable<Session["db"]["storage"]> },
      }) satisfies Session,
  };
});

const { POST } = await import("@/app/api/data/fetch/route");
const post = (url: string, name?: string) =>
  POST(new Request("https://benchjot.vercel.app/api/data/fetch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, ...(name ? { name } : {}) }) }));

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: 0, error: null });
  upload.mockReset().mockResolvedValue({ error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/data/fetch", () => {
  it("enforces the per-hour fetch limit via lab_take before downloading", async () => {
    rpc.mockResolvedValueOnce({ data: 120, error: null });
    const res = await post("https://example.com/iris.csv");
    expect(res.status).toBe(429);
    expect(rpc).toHaveBeenCalledWith("lab_take", { action: "fetch", per_hour: 30 });
    expect((await res.json()).error).toMatch(/30 fetches an hour/);
    expect(upload).not.toHaveBeenCalled();
  });

  it("refuses private and IPv4-mapped IPv6 addresses with 400", async () => {
    for (const url of ["https://[::ffff:169.254.169.254]/meta.json", "https://[::ffff:127.0.0.1]/a.csv"]) {
      const res = await post(url);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/private network/);
    }
    expect(upload).not.toHaveBeenCalled();
  });
});

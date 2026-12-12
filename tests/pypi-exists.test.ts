import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetPypi, onPypi } from "@/lib/server/pypi-exists";

describe("onPypi", () => {
  beforeEach(() => forgetPypi());
  it("drops the code's own modules (404 on PyPI) and keeps real packages", async () => {
    const f = vi.fn(async (url: string) => new Response(null, { status: url.includes("bio_lib") ? 404 : 200 }));
    expect(await onPypi(["chronos-forecasting", "bio_lib"], f as never)).toEqual({ keep: ["chronos-forecasting"], local: ["bio_lib"] });
  });
  it("keeps a name when PyPI can't answer", async () => {
    const down = vi.fn(async () => { throw new Error("offline"); });
    expect((await onPypi(["something"], down as never)).keep).toEqual(["something"]);
    const erred = vi.fn(async () => new Response(null, { status: 503 }));
    expect((await onPypi(["other"], erred as never)).keep).toEqual(["other"]);
  });
  it("asks PyPI once per name", async () => {
    const f = vi.fn(async () => new Response(null, { status: 404 }));
    await onPypi(["helpers_x"], f as never);
    await onPypi(["helpers_x"], f as never);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

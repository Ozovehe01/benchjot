// Back links go where the user came from (lib/web/trail.ts): the trail follows in-app navigation,
// going back pops it, and a page reached from outside falls back to its parent.
import { describe, expect, it } from "vitest";
import { placeName, previous, visit } from "@/lib/web/trail";

const walk = (...paths: string[]) => paths.reduce(visit, [] as string[]);

describe("the back trail", () => {
  it("a note opened from Figures goes back to Figures", () => {
    expect(previous(walk("/", "/figures", "/n/a"))).toBe("/figures");
  });
  it("going back pops, so the next back goes one further", () => {
    const t = walk("/", "/figures", "/n/a", "/figures");
    expect(t).toEqual(["/", "/figures"]);
    expect(previous(t)).toBe("/");
  });
  it("a page reached first (a link, a reload) has no previous page: the parent is used", () => {
    expect(previous(walk("/n/a"))).toBeNull();
    expect(previous(walk("/n/a", "/n/a"))).toBeNull(); // the same page again (a re-render) isn't a visit
  });
  it("note to linked note to back returns to the first note", () => {
    expect(previous(walk("/", "/n/a", "/n/b"))).toBe("/n/a");
  });
  it("keeps the last 30 pages", () => {
    const t = walk(...Array.from({ length: 50 }, (_, i) => `/n/${i}`));
    expect(t).toHaveLength(30);
    expect(t.at(-1)).toBe("/n/49");
  });
  it("names the main places; other pages are named by the caller", () => {
    expect([placeName("/"), placeName("/figures"), placeName("/models?x=1"), placeName("/n/a")]).toEqual(["All notes", "Figures", "Models", null]);
  });
});

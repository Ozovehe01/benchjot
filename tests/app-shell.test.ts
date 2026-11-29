// The signed-in app's desktop frame: a sidebar from lg up, none on full-screen output pages, and
// pages hiding the logo and links the sidebar already has (only inside the shell, only on desktop).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("app shell", () => {
  it("wraps every signed-in page, with the user's name (there are no plans)", () => {
    expect(read("app/(app)/layout.tsx")).toMatch(/<AppShell username=\{account\.username\}>/);
  });

  it("is a desktop-only sidebar, absent on full-screen output pages", () => {
    const shell = read("components/app/app-shell.tsx");
    expect(shell).toContain('className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col');
    expect(shell).toContain("lg:flex");
    expect(shell).toContain("/^\\/n\\/[^/]+\\/out\\//");
    const out = /^\/n\/[^/]+\/out\//;
    expect(out.test("/n/abc/out/s1/0")).toBe(true);
    expect(out.test("/n/abc")).toBe(false);
  });

  it("pages hide their logo and account link only inside the shell on desktop", () => {
    expect(read("app/globals.css")).toMatch(/@media \(min-width: 64rem\) \{\s*\[data-shell\] \.shell-hide \{ display: none; \}/);
    expect(read("components/ui/index.tsx")).toMatch(/<span className=\{left \? "shell-hide hidden sm:block" : "shell-hide"\}>\s*<Logo/);
    expect(read("components/app/account-link.tsx")).toMatch(/href="\/settings"[^>]*className="shell-hide/);
    expect(read("components/notes/note-list.tsx")).toContain("<AccountLink />");
  });

  it("phones reach the main places from a tab bar on the main pages only, never a hidden menu", async () => {
    const { hasTabBar } = await import("@/components/app/tab-bar");
    for (const p of ["/", "/p/x", "/figures", "/data", "/models", "/map"]) expect(hasTabBar(p), p).toBe(true);
    for (const p of ["/n/abc", "/settings", "/deleted"]) expect(hasTabBar(p), p).toBe(false);
    expect(read("components/app/tab-bar.tsx")).toContain("lg:hidden");
    expect(read("components/notes/note-list.tsx")).not.toContain("MoreMenu");
  });

  it("the signed-in home is inside the app's frame too (sidebar, tab bar, account), not the bare list", () => {
    const home = read("app/page.tsx");
    expect(home).toMatch(/if \(await isSignedIn\(\)\) \{[\s\S]*?<AppShell username=\{account\.username\}>\s*<NoteList \/>\s*<\/AppShell>/);
  });
});

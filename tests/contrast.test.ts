// "Nothing washed out by the theme" (the user's rule, 2026-11-06): WCAG contrast for every colour
// pair the live editor and its format bar use, in both themes, read from globals.css.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRAND } from "@/lib/ui/brand";
import { LIVE_COLORS } from "@/lib/editor/live-editor";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
function theme(sel: string): Record<string, string> {
  const b = new RegExp(`${sel}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const vars = Object.fromEntries([...b.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k!, v!.trim()]));
  for (const k of Object.keys(vars)) vars[k] = vars[k]!.replace("var(--charcoal)", BRAND.charcoal).replace("var(--ash)", BRAND.ash);
  return vars;
}
function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

// [what, foreground token, background token, minimum ratio]
const PAIRS: [string, string, string, number][] = [
  ["body text", LIVE_COLORS.text, "bg", 4.5],
  ["markers on the active line", LIVE_COLORS.marker, "bg", 4.5],
  ["checked items", LIVE_COLORS.done, "bg", 4.5],
  ["quote text", LIVE_COLORS.quote, "bg", 4.5],
  ["quote rule", LIVE_COLORS.quoteRule, "bg", 3],
  ["wikilinks", LIVE_COLORS.wikilink, "bg", 4.5],
  ["links", LIVE_COLORS.link, "bg", 4.5],
  ["inline code / math on its chip", LIVE_COLORS.code, LIVE_COLORS.codeBg, 4.5],
  ["fence text on its band", LIVE_COLORS.code, LIVE_COLORS.codeBg, 4.5],
  ["markers inside code chips", LIVE_COLORS.marker, LIVE_COLORS.codeBg, 4.5],
  ["divider rule", LIVE_COLORS.divider, "bg", 3],
  ["checkbox outline", LIVE_COLORS.checkbox, "bg", 3],
  ["checkbox tick on the filled box", LIVE_COLORS.checkboxMark, LIVE_COLORS.checkbox, 4.5],
  ["bullets and numbers", LIVE_COLORS.bullet, "bg", 4.5],
  ["placeholder", LIVE_COLORS.placeholder, "bg", 3],
  // Format bar (format-bar.tsx: text-fg, disabled:text-faint, bg-fg text-bg chip, hover bg-tint)
  ["toolbar glyphs", "fg", "bg", 4.5],
  ["disabled glyphs", "faint", "bg", 3],
  ["active chip against the bar", "fg", "bg", 3],
  ["glyph on the active chip", "bg", "fg", 4.5],
  ["glyph on the pressed/hover chip", "fg", "tint", 4.5],
  ["link suggestion (selected)", "fg", "tint", 4.5],
  ["link suggestion", "muted", "bg", 4.5],
  ["insert sheet items", "fg", "bg", 4.5],
  // Assistant panel (assistant-panel.tsx): your message on its bubble, the work line and activity,
  // the placeholder and timings, the Send button's glyph, and the ✓ / ✗ marks on what it did.
  ["assistant: your message on its bubble", "fg", "tint", 4.5],
  ["assistant: work line, activity, actions", "muted", "bg", 4.5],
  ["assistant: placeholder, timings", "faint", "bg", 4.5],
  ["assistant: Send glyph on its button", "bg", "fg", 4.5],
  ["assistant: ran-cleanly mark", "ok", "bg", 3],
  ["assistant: failed mark", "fail", "bg", 3],
];

describe.each([
  ["dark", theme(":root,\\s*\\.dark")],
  ["light", theme("\\.light")],
])("contrast, %s theme", (_name, t) => {
  it.each(PAIRS)("%s (%s on %s) >= %d:1", (_what, fg, bg, min) => {
    expect(t[fg], fg).toMatch(/^#[0-9a-f]{6}$/i);
    expect(t[bg], bg).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(min);
  });
});

describe("assistant panel uses only tested tokens", () => {
  it("text tokens are fg, muted or faint, bg only on fg, ok and fail only for the marks; tint only behind fg", () => {
    const panel = ["assistant-panel", "assistant-parts", "referee-card"].map((f) => readFileSync(new URL(`../src/components/notes/${f}.tsx`, import.meta.url), "utf8")).join("\n");
    const used = new Set([...panel.matchAll(/\btext-(fg|muted|faint|bg|ok|fail)\b/g)].map((m) => m[1]));
    expect([...used].sort()).toEqual(["bg", "fail", "faint", "fg", "muted", "ok"]);
    expect(panel).toContain('"bg-fg text-bg"');
    for (const m of panel.matchAll(/text-(ok|fail)\b/g)) expect(panel.slice(m.index! - 40, m.index!)).toMatch(/Icon(Check|X)/);
    for (const m of panel.matchAll(/className="([^"]*\bbg-tint\b[^"]*)"/g)) if (!m[1]!.includes("hover:bg-tint")) expect(m[1]).toContain("text-fg");
  });
});

describe("format bar uses only tested tokens", () => {
  it("has no muted/faint glyphs except disabled", () => {
    const bar = readFileSync(new URL("../src/components/notes/format-bar.tsx", import.meta.url), "utf8");
    const toolbar = bar.slice(bar.indexOf("function BarButton"), bar.indexOf("function usePhoneLayout"));
    expect(toolbar).not.toMatch(/text-muted/);
    expect(toolbar.match(/text-faint/g)).toEqual(["text-faint"]);
    expect(toolbar).toContain("disabled:text-faint");
  });
});

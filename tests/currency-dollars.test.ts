import { describe, expect, it } from "vitest";
import { escapeCurrencyDollars as esc } from "@/lib/editor/currency-dollars";

describe("escapeCurrencyDollars", () => {
  it("leaves prices as dollar signs", () => {
    expect(esc("lowest at 05:00 ($4.38) and highest, about $5.9–6.0 at 10:00")).toBe("lowest at 05:00 (\\$4.38) and highest, about \\$5.9–6.0 at 10:00");
    expect(esc("between about $5.3 and $7.8.")).toBe("between about \\$5.3 and \\$7.8.");
    expect(esc("It costs $5.")).toBe("It costs \\$5.");
    expect(esc("from $1 to $2")).toBe("from \\$1 to \\$2");
  });
  it("keeps real maths", () => {
    expect(esc("where $x^2 + y$ holds")).toBe("where $x^2 + y$ holds");
    expect(esc("$\\alpha$, $\\beta$")).toBe("$\\alpha$, $\\beta$");
    expect(esc("n is $5$ here")).toBe("n is $5$ here");
    expect(esc("$$\na = b\n$$")).toBe("$$\na = b\n$$");
    expect(esc("inline $$e=mc^2$$ too")).toBe("inline $$e=mc^2$$ too");
  });
  it("leaves code and escaped dollars alone", () => {
    expect(esc("run `echo $HOME $5` now")).toBe("run `echo $HOME $5` now");
    expect(esc("```\nprice = $5 and $6\n```")).toBe("```\nprice = $5 and $6\n```");
    expect(esc("already \\$5")).toBe("already \\$5");
  });
  it("doesn't pair across paragraphs", () => {
    expect(esc("costs $5\n\nand $x$")).toBe("costs \\$5\n\nand $x$");
  });
});

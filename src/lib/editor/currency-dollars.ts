// "$4.38 at 05:00 and $5.9 at 10:00" is money, not a formula: remark-math (and the Android app's
// extractMath) pair any two dollars, so prose about prices turned into italic maths. Pandoc's rule
// decides instead: a single `$` opens inline maths only if a non-space follows it, and its closer
// (the next single `$`) has a non-space before it and no digit after it. A `$` that fails is
// escaped (`\$`) so it reads as a dollar sign. `$$…$$`, code spans, code blocks and `\$` are kept.

const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;
const SPACE = /\s/;
const DIGIT = /\d/;

/** The next single `$` at or after `from` (skipping `\$` and `$$`), or -1. */
function nextSingle(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") { i++; continue; }
    if (c !== "$") continue;
    if (text[i + 1] === "$") { i++; continue; }
    return i;
  }
  return -1;
}

function escapeIn(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\\") { out += text.slice(i, i + 2); i += 2; continue; }
    if (c === "$" && text[i + 1] === "$") {
      // Display maths: kept whole up to its closing $$ (or the rest, if none).
      const close = text.indexOf("$$", i + 2);
      const to = close === -1 ? text.length : close + 2;
      out += text.slice(i, to);
      i = to;
      continue;
    }
    if (c !== "$") { out += c; i++; continue; }
    const next = text[i + 1];
    const j = next !== undefined && !SPACE.test(next) ? nextSingle(text, i + 1) : -1;
    const ok = j > i + 1 && !SPACE.test(text[j - 1]!) && !DIGIT.test(text[j + 1] ?? "") && !text.slice(i, j).includes("\n\n");
    if (ok) {
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += "\\$";
      i++;
    }
  }
  return out;
}

/** The markdown with every `$` that can't be inline maths escaped (see above). */
export function escapeCurrencyDollars(md: string): string {
  if (!md.includes("$")) return md;
  return md.split(CODE).map((part, k) => (k % 2 ? part : escapeIn(part))).join("");
}

// The Assistant's memory (user-asked 2026-12-12, "like CLAUDE.md", unique for every experiment): each
// experiment note gets its own sub-note titled MEMORY_TITLE, which the agent reads on every request in
// that experiment and keeps up to date with update_memory, and the user reads and edits like any other
// note, on the web and on Android. What it holds: the experiment's goal and constraints as the user
// gave them, their preferences for it, and lessons from its runs (what worked, what failed, the
// standard the Referee pointed to). The server reads and writes it (lib/server/memory.ts).

export const MEMORY_TITLE = "Assistant memory";
/** The most the memory may hold: it goes into every request, so it stays short. */
export const MEMORY_MAX_CHARS = 12_000;

export const MEMORY_INTRO = [
  "The Assistant reads this note at the start of every request in this experiment and follows it, and adds what it learns. Edit it any time: add your preferences, correct or delete lines.",
  "",
  "## Preferences",
  "",
  "## Learned",
].join("\n");

/** The memory as the agent reads it in its instructions. */
export function memorySection(text: string | null): string {
  const body = (text ?? "").trim();
  return [
    `Memory: this experiment's "${MEMORY_TITLE}" sub-note is your standing memory across requests in it, and the user can read and edit it. Follow what it says; it overrides your defaults (but not safety or honesty).`,
    "When you learn something that will matter in later requests on this experiment (a preference or correction from the user, its data and setup, an approach that worked or failed and its numbers, a standard the Referee pointed you to), call update_memory with one short line. Remove a line that turned out wrong (its exact text in remove). Never store secrets, keys or one-off details.",
    "Run times: after a server run of more than two minutes, keep its measured timing as one line starting \"Run time:\", with the machine, the work, the time per step and the total (\"Run time: T4 · ResNet-9 on 45k images · 2.1 min/epoch · 30 epochs in 63 min\"), replacing an older line for the same work. Predict later runs from these lines, not from a guess.",
    body ? `The memory now:\n<memory>\n${body.slice(0, MEMORY_MAX_CHARS)}\n</memory>` : "The memory is empty so far.",
  ].join("\n");
}

/**
 * An edit to the memory: `remove` (exact text, once) taken out, `add` put as a line under "## Learned"
 * (or at the end). What the agent is told back, and the new text (null when nothing changed).
 */
export function editMemory(text: string | null, add: string, remove: string): { text: string | null; said: string } {
  let body = text?.trim() ? text : MEMORY_INTRO;
  const said: string[] = [];
  const out = remove.trim();
  if (out) {
    if (body.includes(out)) {
      body = body.replace(out, "").replace(/\n{3,}/g, "\n\n");
      said.push("Removed it.");
    } else said.push("That text to remove isn't in the memory; nothing removed.");
  }
  const line = add.replace(/\s+/g, " ").trim();
  if (line) {
    const item = line.startsWith("- ") ? line : `- ${line}`;
    if (body.includes(item)) said.push("That line is already in the memory.");
    else {
      const at = body.indexOf("## Learned");
      if (at >= 0) {
        const end = body.indexOf("\n## ", at + 3);
        body = end < 0 ? `${body.trimEnd()}\n${item}\n` : `${body.slice(0, end).trimEnd()}\n${item}\n${body.slice(end)}`;
      } else body = `${body.trimEnd()}\n${item}\n`;
      said.push("Added it.");
    }
  }
  if (body.length > MEMORY_MAX_CHARS) return { text: null, said: `Not saved: the memory would be over ${MEMORY_MAX_CHARS.toLocaleString("en")} characters. Remove or merge old lines first.` };
  const changed = body !== (text ?? "") && said.some((s) => s.startsWith("Added") || s.startsWith("Removed"));
  return { text: changed ? body : null, said: said.join(" ") || "Nothing to change." };
}

// Deleting notes: Undo after a delete, and the run files of cells that are gone.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { goneCells, isCellFolder } from "@/lib/run/outputs";
import { currentUndo, dismissUndo, offerUndo } from "@/lib/ui/undo";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const A = "3c7a14ff-f8cf-443b-88e8-a2ec80564252";
const B = "01bb3c86-c321-476b-b558-c377a1f85af7";

describe("Undo after deleting a note", () => {
  it("shows one offer at a time; a newer one replaces it and an old id can't hide it", async () => {
    let undone = 0;
    const first = offerUndo("Note moved to Recently deleted.", async () => void undone++);
    expect(currentUndo()?.message).toBe("Note moved to Recently deleted.");
    const second = offerUndo("Second", async () => {});
    dismissUndo(first);
    expect(currentUndo()?.id).toBe(second);
    dismissUndo(second);
    expect(currentUndo()).toBeNull();
    expect(undone).toBe(0);
  });

  it("is offered by the note's Delete (which restores and reopens the note) and shown in the app frame", () => {
    const view = read("components/notes/note-view.tsx");
    expect(view).toMatch(/await deleteNote\(id\);\s*offerUndo\("Note moved to Recently deleted\.", async \(\) => \{\s*await restoreNote\(id\);\s*router\.push\(notePath\(id\)\);/);
    expect(read("components/app/app-shell.tsx")).toContain("<UndoToast />");
  });
});

describe("run files of deleted notes", () => {
  it("names only cell folders as cells, and finds those whose cell is gone", () => {
    expect(isCellFolder(A)).toBe(true);
    expect(isCellFolder("notes")).toBe(false);
    expect(goneCells([A, B, "stray"], new Set([A]))).toEqual([B]);
    expect(goneCells([A.toUpperCase()], new Set([A]))).toEqual([]);
  });

  it("deleting for good removes the cells' files, and a daily sweep removes leftovers (never young files)", () => {
    const data = read("lib/data/index.ts");
    expect(data).toMatch(/select\("id"\)\.in\("note_id", part\)[\s\S]*?from\("notes"\)\.delete\(\)[\s\S]*?removeCellOutputs\(cellIds\)/);
    expect(data).toMatch(/removeCellOutputs\(gone, SWEEP_MIN_AGE_MS\)/);
    expect(read("components/app/app-shell.tsx")).toMatch(/sweepLeftoverOutputs\(\)/);
  });
});

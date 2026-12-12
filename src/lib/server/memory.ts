// The Assistant's memory note, read and written as the user (RLS applies): lib/ai/memory.ts.
import { MEMORY_INTRO, MEMORY_MAX_CHARS, MEMORY_TITLE, editMemory } from "@/lib/ai/memory";
import { withStandards } from "@/lib/ai/referee";
import type { Session } from "./session";

type Row = { id: string; notes: string };

/** The experiment's memory sub-note (its child titled MEMORY_TITLE). */
async function find(session: Session, noteId: string): Promise<Row | null> {
  if (!session.db.from) return null;
  const r = await session.db.from("notes").select("id, notes").eq("parent_id", noteId).eq("title", MEMORY_TITLE).is("deleted_at", null).order("created_at").limit(1).maybeSingle();
  if (r.error) console.warn("memory: not read", r.error.code, r.error.message);
  return (r.data as Row | null) ?? null;
}

/** The memory's text, or null when there's none (or it can't be read: the request goes on without it). */
export async function readMemory(session: Session, noteId: string | undefined): Promise<string | null> {
  if (!noteId) return null;
  try {
    return (await find(session, noteId))?.notes ?? null;
  } catch {
    return null;
  }
}

/** Applies update_memory: what the agent is told back. Makes the sub-note (in the experiment's project) the first time. */
export async function updateMemory(session: Session, noteId: string | undefined, add: string, remove: string): Promise<string> {
  if (!session.db.from || !noteId) return "The memory can't be reached from this app version.";
  try {
    const row = await find(session, noteId);
    const { text, said } = editMemory(row?.notes ?? null, add, remove);
    if (text === null) return said;
    const now = new Date().toISOString();
    const r = row
      ? await session.db.from("notes").update({ notes: text, updated_at: now }).eq("id", row.id)
      : await session.db.from("notes").insert({ title: MEMORY_TITLE, notes: text, parent_id: noteId, project_id: await projectOf(session, noteId) });
    if (r.error) {
      console.warn("memory: not saved", r.error.code, r.error.message);
      return "The memory couldn't be saved this time.";
    }
    return `${said} (The user sees it in this experiment's "${MEMORY_TITLE}" sub-note.)`;
  } catch {
    return "The memory couldn't be saved this time.";
  }
}

async function projectOf(session: Session, noteId: string): Promise<string | null> {
  const r = await session.db.from!("notes").select("project_id").eq("id", noteId).maybeSingle();
  return ((r.data as { project_id: string | null } | null)?.project_id) ?? null;
}

/** Puts the Referee's standards card in the experiment's memory (replacing an older one); whether it was saved. */
export async function saveStandards(session: Session, noteId: string | undefined, card: string): Promise<boolean> {
  if (!session.db.from || !noteId) {
    console.warn("memory: standards not saved", noteId ? "no database" : "no note id");
    return false;
  }
  try {
    const row = await find(session, noteId);
    const text = withStandards(row?.notes ?? null, card, MEMORY_INTRO);
    if (text.length > MEMORY_MAX_CHARS) return false;
    const r = row
      ? await session.db.from("notes").update({ notes: text, updated_at: new Date().toISOString() }).eq("id", row.id)
      : await session.db.from("notes").insert({ title: MEMORY_TITLE, notes: text, parent_id: noteId, project_id: await projectOf(session, noteId) });
    if (r.error) console.warn("memory: standards not saved", r.error.code, r.error.message);
    return !r.error;
  } catch (e) {
    console.warn("memory: standards not saved", e);
    return false;
  }
}

"use client";
// The Undo message: after an action that can be taken back (deleting a note), the app shows one short
// message with Undo for a few seconds, wherever the user lands. One at a time: a newer one replaces it.
import { useSyncExternalStore } from "react";

export type UndoOffer = { id: number; message: string; undo: () => Promise<void> };

export const UNDO_SECONDS = 8;

let current: UndoOffer | null = null;
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Shows the message with Undo; returns its id. */
export function offerUndo(message: string, undo: () => Promise<void>): number {
  current = { id: nextId++, message, undo };
  emit();
  return current.id;
}

/** Hides the message, if it is still this one (a newer message stays). */
export function dismissUndo(id: number): void {
  if (current?.id !== id) return;
  current = null;
  emit();
}

export function currentUndo(): UndoOffer | null {
  return current;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function useUndoOffer(): UndoOffer | null {
  return useSyncExternalStore(subscribe, currentUndo, () => null);
}

"use client";
// The Undo message (lib/ui/undo.ts) at the bottom of the screen, above the phone tab bar: the
// message, Undo, and a close button. It goes after a few seconds, or once Undo has worked.
import { useEffect, useState } from "react";
import { dismissUndo, UNDO_SECONDS, useUndoOffer } from "@/lib/ui/undo";
import { userMessage } from "@/lib/ui/user-message";

export function UndoToast() {
  const offer = useUndoOffer();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBusy(false);
    setError(null);
    if (!offer) return;
    const t = window.setTimeout(() => dismissUndo(offer.id), UNDO_SECONDS * 1000);
    return () => window.clearTimeout(t);
  }, [offer]);

  if (!offer) return null;
  async function undo() {
    if (!offer || busy) return;
    setBusy(true);
    setError(null);
    try {
      await offer.undo();
      dismissUndo(offer.id);
    } catch (e) {
      setError(userMessage(e, "restore"));
      setBusy(false);
    }
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 z-50 flex justify-center px-4" style={{ bottom: "calc(var(--tabbar, 0px) + 1rem)" }}>
      <div role="status" className="pointer-events-auto flex max-w-md items-center gap-4 rounded-xl border border-line bg-raise px-4 py-2.5 text-sm text-fg shadow-lg">
        <span className="min-w-0 flex-1">{error ?? offer.message}</span>
        <button
          type="button"
          onClick={() => void undo()}
          disabled={busy}
          className="-mx-1.5 min-h-10 rounded-md px-1.5 font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/40 disabled:opacity-60"
        >
          {busy ? "Restoring…" : "Undo"}
        </button>
        <button
          type="button"
          aria-label="Close"
          onClick={() => dismissUndo(offer.id)}
          className="-mr-1.5 flex size-8 items-center justify-center rounded-md text-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/40"
        >
          ×
        </button>
      </div>
    </div>
  );
}

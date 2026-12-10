"use client";
// The signed-in app's frame. Phones: the page (each has its own top bar) and, on the main pages, a tab
// bar at the bottom (TabBar). Desktop
// (lg, 1024px+): a sidebar with New note, the main places, the projects and the account, beside the
// page; pages then hide their own logo and links the sidebar has (`shell-hide`, globals.css).
// A full-screen output page (/n/<id>/out/...) gets no sidebar.
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createNote, createProject, sweepLeftoverOutputs, useProjects } from "@/lib/data";
import { cn } from "@/lib/ui/format";
import { userMessage } from "@/lib/ui/user-message";
import { UpdateBanner } from "./update-banner";
import { UndoToast } from "./undo-toast";
import { SidebarBody } from "./sidebar-body";
import { hasTabBar, TabBar } from "./tab-bar";
import { UsernameContext } from "./account-link";
import { readTrail, saveTrail, visit } from "@/lib/web/trail";

const SWEEP_KEY = "benchjot-outputs-swept";
const SWEEP_EVERY_MS = 24 * 60 * 60_000;

export function AppShell({ children, username }: { children: React.ReactNode; username: string }) {
  const path = usePathname() ?? "/";
  const router = useRouter();
  const { data: projects } = useProjects();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Where the user has been in this tab, for back links that return there (BackLink).
  useEffect(() => saveTrail(visit(readTrail(), path)), [path]);
  // Notes used to be kept in the browser for offline use: forget any such copy (and the old notes folder).
  useEffect(() => {
    try {
      indexedDB?.deleteDatabase("benchjot-offline");
      indexedDB?.deleteDatabase("benchjot-folder");
    } catch {}
  }, []);
  // Once a day per browser, a moment after opening: remove run files whose cells are gone
  // (sweepLeftoverOutputs). Quiet and best effort.
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        const last = Number(localStorage.getItem(SWEEP_KEY) ?? 0);
        if (Date.now() - last < SWEEP_EVERY_MS) return;
        localStorage.setItem(SWEEP_KEY, String(Date.now()));
      } catch {
        return; // no storage (private window): skip, rather than sweep on every page
      }
      void sweepLeftoverOutputs().catch(() => {});
    }, 5000);
    return () => window.clearTimeout(t);
  }, []);
  if (/^\/n\/[^/]+\/out\//.test(path)) return <><UpdateBanner />{children}</>;

  const projectId = /^\/p\/([^/]+)/.exec(path)?.[1] ?? null;
  async function newNote() {
    setBusy(true);
    setError(null);
    try {
      const note = await createNote("", projectId);
      router.push(`/n/${note.id}`);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function addProject(name: string) {
    setError(null);
    try {
      await createProject(name);
    } catch (e) {
      setError(userMessage(e));
    }
  }

  return (
    <UsernameContext.Provider value={username}>
    <div data-shell className={cn("lg:pl-64", hasTabBar(path) && "has-tabs")}>
      <aside aria-label="Workspace" className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col bg-shell px-3 lg:flex">
        <SidebarBody path={path} projects={projects ?? []} projectId={projectId} username={username} onNewNote={() => void newNote()} onCreateProject={addProject} busy={busy} error={error} onDismissError={() => setError(null)} />
      </aside>
      <UpdateBanner />
      {children}
      {hasTabBar(path) && <TabBar path={path} />}
      <UndoToast />
    </div>
    </UsernameContext.Provider>
  );
}


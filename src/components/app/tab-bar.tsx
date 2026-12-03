"use client";
// The phone's main places, always in reach at the bottom (a tab bar, as phone apps do): Notes,
// Figures, Data, Models and Map. On the main pages only; inside a note the editor keeps the whole
// screen. Desktop has the sidebar instead (lg and up hide this).
import Link from "next/link";
import { cn } from "@/lib/ui/format";
import { IconCpu, IconDatabase, IconImage, IconMap, IconNote } from "../ui";

const TABS = [
  { href: "/", label: "Notes", icon: IconNote, on: (p: string) => p === "/" || p.startsWith("/p/") },
  { href: "/figures", label: "Figures", icon: IconImage, on: (p: string) => p.startsWith("/figures") },
  { href: "/data", label: "Data", icon: IconDatabase, on: (p: string) => p.startsWith("/data") },
  { href: "/models", label: "Models", icon: IconCpu, on: (p: string) => p.startsWith("/models") },
  { href: "/map", label: "Map", icon: IconMap, on: (p: string) => p.startsWith("/map") },
] as const;

/** Whether the page at `path` is one of the main places, so it shows the tab bar on a phone. */
export const hasTabBar = (path: string) => TABS.some((t) => t.on(path));

export function TabBar({ path }: { path: string }) {
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-bg/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden">
      <ul className="mx-auto flex h-14 max-w-xl">
        {TABS.map((t) => {
          const on = t.on(path);
          return (
            <li key={t.href} className="flex-1">
              <Link
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={cn("flex h-full flex-col items-center justify-center gap-1 text-[11px] transition-colors active:bg-tint/60", on ? "font-medium text-fg" : "text-faint")}
              >
                <t.icon className="size-[22px]" />
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

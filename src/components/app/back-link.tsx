"use client";
// "‹ Figures": the back link on inner pages (a note, an output, Settings, a project, Recently
// deleted). It goes to the page the user came from in this tab, named; when they arrived from
// outside (a shared link, a reload), to the page's parent (`href`, `label`).
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { previous, placeName, readTrail, visit } from "@/lib/web/trail";
import { cn } from "@/lib/ui/format";
import { IconChevron } from "../ui";

/** `compact`: on a phone only the chevron shows (a crowded top bar, as a note's); the name from sm up. */
export function BackLink({ href, label, className, compact = false }: { href: string; label: string; className?: string; compact?: boolean }) {
  const path = usePathname() ?? "/";
  const router = useRouter();
  const [from, setFrom] = useState<string | null>(null);
  // Read after mount (sessionStorage). This runs before the shell records the visit (a child's effect
  // runs first), so the visit is applied here too; visit() is idempotent, so the result is the same.
  useEffect(() => setFrom(previous(visit(readTrail(), path))), [path]);
  const to = from && from !== path ? from : null;
  // A main place is named; another page (a note, a project) is "Back" unless it is the parent itself.
  const name = to ? (placeName(to) ?? (to === href ? label : "Back")) : label;
  const cls = cn("-ml-1.5 inline-flex min-h-12 min-w-11 shrink-0 items-center gap-1 rounded-md pl-0.5 pr-2 text-sm text-muted transition-colors hover:bg-tint/70 hover:text-fg", className);
  const body = (
    <>
      <IconChevron aria-hidden className="size-4 shrink-0 rotate-180" />
      <span className={cn("truncate", compact && "hidden sm:inline")}>{name}</span>
    </>
  );
  return to ? (
    <button type="button" onClick={() => router.back()} aria-label={`Back to ${name}`} className={cls}>
      {body}
    </button>
  ) : (
    <Link href={href} aria-label={`Back to ${name}`} className={cls}>
      {body}
    </Link>
  );
}

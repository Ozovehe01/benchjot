// One visual on Figures: the picture on white, its title, and where it came from. Presentational, so
// the landing's showcase draws the very same card.
import Link from "next/link";

export function FigureCard({ href, src, alt, title, sub, meta }: { href: string; src?: string; alt: string; title: string; sub: string; meta?: string }) {
  return (
    <Link href={href} className="group block">
      <span className="block overflow-hidden rounded-xl bg-white ring-1 ring-inset ring-black/5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src && <img src={src} alt={alt} loading="lazy" className="aspect-[4/3] w-full object-contain transition-[transform,filter] group-hover:scale-[1.01] dark:brightness-[0.94] dark:group-hover:brightness-100" />}
      </span>
      <span className="mt-2.5 block truncate text-[14px] font-medium text-fg">{title}</span>
      <span className="mt-0.5 flex items-baseline gap-1.5 text-xs text-faint">
        <span className="min-w-0 truncate">{sub}</span>
        {meta && <span className="shrink-0 tabular-nums">· {meta}</span>}
      </span>
    </Link>
  );
}

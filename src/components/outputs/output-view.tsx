"use client";
// One figure, table or chart on its own page: pinch / wheel zoom for images, the
// chart library's own zoom, pan, hover and legend toggles for charts, every row
// kept for tables; and a format picker to download it. No data access: the caller says
// where the files are (`urls`, `read`), so the landing's example note uses it as is.
import { BackLink } from "../app/back-link";
import { useEffect, useRef, useState } from "react";
import { convertImage, pngToPdf, type DrawnChart } from "@/lib/run/charts";
import { dragStep, zoomAt, type View } from "@/lib/ui/pan-zoom";
import { displayFile, downloadFormats, downloadName, MIME, outputLabel, previewCsv, videoFile, type DownloadFormat, type FigureFormat, type OutputItem } from "@/lib/run/outputs";
import { chartHtml } from "@/lib/run/chart-html";
import { saveBlob } from "@/lib/files/save-file";
import { ChartView } from "./chart-view";
import { TablePreview } from "./run-outputs";
import { Button, Column, TextLink, TopBar } from "../ui";
import { FriendlyError, userMessage } from "@/lib/ui/user-message";

const MIN_IMAGE_ZOOM = 1;
const MAX_IMAGE_ZOOM = 8;
const HOME: View = { k: 1, x: 0, y: 0 };

/** An image that pinches, drags and wheel-zooms (1x–8x); double-tap toggles 2.5x / fit. */
/** Widest an image is shown: its own width at most 1.5x (more blurs it), within the desktop column. */
const imageMaxWidth = (width: number | undefined) => (width ? Math.min(1040, Math.round(width * 1.5)) : 1040);

function ZoomableImage({ src, alt, maxWidth }: { src: string; alt: string; maxWidth: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(HOME);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const lastTap = useRef(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView(clampPan(zoomAt(viewRef.current, Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM), r));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const local = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function down(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    const now = Date.now();
    if (pointers.current.size === 1 && now - lastTap.current < 300) {
      const p = local(e);
      setView(viewRef.current.k > 1.01 ? HOME : clampPan(zoomAt(HOME, 2.5, p.x, p.y, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM), box.current!.getBoundingClientRect()));
      lastTap.current = 0;
    } else lastTap.current = now;
  }
  function move(e: React.PointerEvent) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const p = local(e);
    const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1] ?? null;
    pointers.current.set(e.pointerId, p);
    setView(clampPan(dragStep(viewRef.current, prev, p, other, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM), box.current!.getBoundingClientRect()));
  }
  const up = (e: React.PointerEvent) => void pointers.current.delete(e.pointerId);

  return (
    <div
      ref={box}
      className="relative mx-auto min-h-0 w-full flex-1 touch-none select-none overflow-hidden"
      style={{ maxWidth }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      aria-label="Pinch or scroll to zoom, drag to move, double-tap to reset"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        draggable={false}
        className="h-full w-full object-contain"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: "0 0" }}
      />
    </div>
  );
}

/** Keeps a zoomed image covering its box (no panning it off screen). */
function clampPan(v: View, r: DOMRect): View {
  const minX = r.width - r.width * v.k;
  const minY = r.height - r.height * v.k;
  return { k: v.k, x: Math.min(0, Math.max(minX, v.x)), y: Math.min(0, Math.max(minY, v.y)) };
}

type Read = (name: string) => Promise<Uint8Array>;
/** Makes a kept figure's SVG / PDF in Python: (figure file, format, matplotlib that kept it). The note page passes renderFigure. */
type RenderFigure = (data: Uint8Array, format: FigureFormat, matplotlib: string | undefined) => Promise<Uint8Array>;

async function download(item: OutputItem, read: Read, figure: RenderFigure | undefined, f: DownloadFormat, chart: DrawnChart | null, name: string) {
  if (f.how === "file") {
    const data = await read(f.file);
    return saveBlob(name, new Blob([data as BlobPart], { type: MIME[f.format] }));
  }
  if (f.how === "figure") {
    if (!figure) throw new FriendlyError("This figure's SVG and PDF are made in the app.");
    const data = await read(f.file);
    const made = item.kind === "image" ? item.matplotlib : undefined;
    return saveBlob(name, new Blob([(await figure(data, f.format, made)) as BlobPart], { type: MIME[f.format] }));
  }
  if (f.how === "convert") {
    const data = await read(f.from);
    return saveBlob(name, await convertImage(new Blob([data as BlobPart], { type: MIME.png }), f.format, "#ffffff"));
  }
  if (item.kind === "table") return saveBlob(name, new Blob([previewCsv(item)], { type: MIME.csv }));
  if (item.kind === "chart" && f.format === "html") {
    if (!item.files.json) throw new FriendlyError("This chart's data wasn't kept, so it can't be saved as a page.");
    const spec = new TextDecoder().decode(await read(item.files.json));
    return saveBlob(name, new Blob([chartHtml(item.lib, item.version, spec, item.title)], { type: MIME.html }));
  }
  if (!chart) throw new FriendlyError("The chart is still drawing. Try again in a moment.");
  if (f.format === "pdf") return saveBlob(name, await pngToPdf(await chart.image("png", 2), 2));
  return saveBlob(name, await chart.image(f.format as "png" | "jpg" | "webp" | "svg"));
}

/**
 * Output `index` of a run's `items`. `urls`: each file's address by name (undefined while
 * loading); `read`: a file's bytes for downloads; `figure` makes a kept figure's SVG / PDF; `base` names downloads; `back` and
 * `step(i)` are links; `missing` is shown when there's no such output.
 */
export function OutputView({
  items,
  index,
  urls,
  read,
  figure,
  base,
  back,
  step,
  missing,
  badge,
  backLabel = "Note",
}: {
  items: readonly OutputItem[] | null;
  index: number;
  urls: Readonly<Record<string, string>> | undefined;
  read: Read;
  figure?: RenderFigure;
  base: string;
  back: string;
  step: (index: number) => string;
  missing: string;
  /** Shown above the output's label (the landing sample's "Sample note" tag). */
  badge?: React.ReactNode;
  backLabel?: string;
}) {
  const item = items?.[index];
  const formats = item ? downloadFormats(item) : [];
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chart = useRef<DrawnChart | null>(null);
  const backLink = <BackLink href={back} label={backLabel ?? "Note"} />;
  const count = items?.length ?? 0;

  if (!item) {
    return (
      <Column>
        <TopBar left={backLink} />
        <p className="py-8 text-sm text-muted">{missing}</p>
      </Column>
    );
  }

  const chosen = formats[Math.min(pick, formats.length - 1)];
  async function save() {
    if (!chosen || !item) return;
    setBusy(true);
    setError(null);
    try {
      await download(item, read, figure, chosen, chart.current, downloadName(base, index, chosen.format));
    } catch (e) {
      setError(userMessage(e, "download"));
    } finally {
      setBusy(false);
    }
  }

  const label = `${outputLabel(item)}${item.kind !== "table" && item.title ? ` · ${item.title}` : ""}`;
  return (
    <div className="flex h-dvh flex-col">
      <Column>
        <TopBar
          left={backLink}
          right={
            count > 1 && (
              <span className="flex items-center gap-4 text-sm">
                {index > 0 && (
                  <TextLink href={step(index - 1)} aria-label="Previous output">
                    Prev
                  </TextLink>
                )}
                <span className="font-mono text-xs text-faint">
                  {index + 1} / {count}
                </span>
                {index < count - 1 && (
                  <TextLink href={step(index + 1)} aria-label="Next output">
                    Next
                  </TextLink>
                )}
              </span>
            )
          }
        />
        {badge && <div className="pb-2">{badge}</div>}
        <h1 className="truncate pb-2 font-mono text-xs text-faint">{label}</h1>
      </Column>

      <main className="flex min-h-0 flex-1 flex-col">
        {item.kind === "image" &&
          (urls?.[videoFile(item) ?? ""] ? (
            <video src={urls[videoFile(item)!]} controls loop playsInline aria-label={item.title || label} className="mx-auto min-h-0 w-full flex-1 object-contain" style={{ maxWidth: imageMaxWidth(item.width) }} />
          ) : urls?.[displayFile(item) ?? ""] ? (
            <ZoomableImage src={urls[displayFile(item)!]!} alt={item.title || label} maxWidth={imageMaxWidth(item.width)} />
          ) : (
            <div className="flex-1" />
          ))}
        {item.kind === "chart" && (
          <Column className="flex min-h-0 flex-1 flex-col">
            <ChartView item={item} specUrl={item.files.json ? urls?.[item.files.json] : undefined} interactive className="min-h-0 flex-1" onReady={(c) => (chart.current = c)} />
          </Column>
        )}
        {item.kind === "table" && (
          <Column className="min-h-0 flex-1 overflow-auto">
            <TablePreview table={item} rows={item.rows.length} />
          </Column>
        )}
      </main>

      <Column className="border-t border-line pb-[max(env(safe-area-inset-bottom),0.5rem)]">
        <div className="flex items-center justify-between gap-4">
          <label className="flex min-h-12 items-center gap-2 text-sm text-muted">
            Format
            <select
              value={pick}
              onChange={(e) => setPick(Number(e.target.value))}
              aria-label="Download format"
              className="min-h-12 cursor-pointer appearance-none bg-transparent px-1 text-fg outline-none"
            >
              {formats.map((f, i) => (
                <option key={f.format + f.how} value={i}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <Button onClick={save} disabled={busy || !chosen}>
            {busy ? "Preparing…" : "Download"}
          </Button>
        </div>
        {error && <p className="pb-2 font-mono text-xs text-muted">{error}</p>}
      </Column>
    </div>
  );
}

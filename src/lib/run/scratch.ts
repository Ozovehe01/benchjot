"use client";
// The Assistant's try_code: throwaway code run outside the note (a terminal, not a cell), its output
// collected and handed back. The device runs Python and R in the browser's worker (with the Data
// library's files the code names); the server runs every language as one short run (/api/run, up to
// its 4-minute cap) without a GPU. Nothing is saved anywhere.
import type { LanguageId } from "../code/languages";
import type { RunWhere, ScratchRun } from "../ai/agent";
import type { RunHandle, RunResult, Stream } from "./types";

/** The most of each stream kept (the agent reads the end of it). */
const KEEP = 60_000;

export async function scratchRun(language: LanguageId, code: string, where: RunWhere, signal: AbortSignal): Promise<ScratchRun> {
  const out = { stdout: "", stderr: "" };
  const onOutput = (stream: Stream, text: string) => {
    const key = stream === "stderr" ? "stderr" : "stdout";
    out[key] = (out[key] + text).slice(-KEEP);
  };
  let ranOn: RunWhere = where;
  let handle: RunHandle;
  if (where === "device" && (language === "python" || language === "r")) {
    const { runCode } = await import("./runner");
    handle = runCode(language, code, { onStatus: () => {}, onOutput }, 4 * 60_000, language === "python" ? await libraryFiles(code) : []);
  } else {
    ranOn = "server";
    handle = await onServer(language, code, onOutput);
  }
  let r = await follow(handle, signal);
  // A library the browser hasn't got: tried on the server instead, as a cell would be.
  if (ranOn === "device" && r.needsServer) {
    out.stdout = "";
    out.stderr = "";
    ranOn = "server";
    r = await follow(await onServer(language, code, onOutput), signal);
  }
  const stderr = [out.stderr, r.outcome !== "ok" && r.error?.text && !out.stderr.includes(r.error.text) ? r.error.text : ""].filter(Boolean).join("\n");
  return { outcome: r.outcome, stdout: out.stdout, stderr, ms: r.ms, where: ranOn };
}

async function onServer(language: string, code: string, onOutput: (stream: Stream, text: string) => void): Promise<RunHandle> {
  const { runOnServer } = await import("./server-client");
  return runOnServer(language, code, onOutput, () => {}, { gpuOk: false });
}

/** The run's result; the Assistant's Stop stops it. */
function follow(h: RunHandle, signal: AbortSignal): Promise<RunResult> {
  if (signal.aborted) h.stop();
  else signal.addEventListener("abort", () => h.stop(), { once: true });
  return h.done;
}

/** Datasets from the Data library the code names, signed for the browser to fetch (none when the library can't be read). */
async function libraryFiles(code: string): Promise<{ name: string; url: string }[]> {
  try {
    const { listDatasets, signDatasets } = await import("../data/datasets");
    const { datasetsIn } = await import("./datasets-match");
    const used = datasetsIn(code, (await listDatasets()).map((d) => d.name));
    return used.length ? await signDatasets(used) : [];
  } catch {
    return [];
  }
}

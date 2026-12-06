"use client";
// Run outputs in Supabase Storage (private bucket, owner-only RLS by folder):
// upload a finished run's files, sign URLs to show them, delete a replaced run's, and delete
// every file of cells that are gone (notes deleted for good).
// The only module that talks to the run-outputs bucket.
import useSWR from "swr";
import { supabase } from "../data/supabase/client";
import { firstIssue } from "../notes/schemas";
import { manifest as manifestSchema, MIME, OUTPUTS_BUCKET, outputDir, outputPath, outputPaths, type CapturedOutputs, type SavedOutputs } from "./outputs";

const bucket = () => supabase().storage.from(OUTPUTS_BUCKET);
const ext = (name: string) => name.slice(name.lastIndexOf(".") + 1);
const SIGNED_SECONDS = 60 * 60;

async function userId(): Promise<string> {
  const { data } = await supabase().auth.getSession();
  const id = data.session?.user.id;
  if (!id) throw Object.assign(new Error("no session for outputs"), { status: 401 });
  return id;
}

/** Uploads every output file of a run into a fresh folder; returns what the run record keeps. */
export async function uploadOutputs(cellId: string, captured: CapturedOutputs): Promise<SavedOutputs> {
  const parsed = manifestSchema.safeParse(captured.manifest);
  if (!parsed.success) throw new Error(`Outputs don't match the contract: ${firstIssue(parsed.error)}`);
  const dir = outputDir(await userId(), cellId, crypto.randomUUID());
  const names = parsed.data.items.flatMap((i) => Object.values(i.files) as string[]);
  await Promise.all(
    names.map(async (name) => {
      const data = captured.files[name];
      if (!data) throw new Error(`Output file ${name} is missing`);
      const { error } = await bucket().upload(outputPath(dir, name), data, { contentType: MIME[ext(name)] ?? "application/octet-stream", upsert: false });
      if (error) throw new Error(error.message, { cause: error });
    }),
  );
  return { ...parsed.data, dir };
}

/** Best effort: a replaced or cleared run's files. Failures only leave orphans in the user's own folder. */
export async function deleteOutputs(o: SavedOutputs | null | undefined): Promise<void> {
  if (!o) return;
  const paths = outputPaths(o);
  if (paths.length) await bucket().remove(paths);
}

const LIST_PAGE = 1000;
const REMOVE_BATCH = 100;

/** One level of a folder (files and sub-folders), every page of it. */
async function listAll(prefix: string): Promise<{ name: string; id: string | null; created_at: string | null }[]> {
  const out: { name: string; id: string | null; created_at: string | null }[] = [];
  for (let offset = 0; ; offset += LIST_PAGE) {
    const { data, error } = await bucket().list(prefix, { limit: LIST_PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(error.message, { cause: error });
    out.push(...(data ?? []));
    if (!data || data.length < LIST_PAGE) return out;
  }
}

/** The cells that have run files in the user's folder (their folder names, as Storage keeps them). */
export async function listOutputCells(): Promise<string[]> {
  return (await listAll(await userId())).filter((e) => e.id === null).map((e) => e.name);
}

/**
 * Deletes every run file of these cells (every run, not just the last), for notes deleted for good.
 * With olderThanMs, only files at least that old go, so a run still uploading is never touched.
 * Returns how many files were removed.
 */
export async function removeCellOutputs(cellIds: readonly string[], olderThanMs = 0): Promise<number> {
  const uid = await userId();
  const cutoff = Date.now() - olderThanMs;
  const paths: string[] = [];
  for (const cell of cellIds) {
    for (const run of await listAll(`${uid}/${cell}`)) {
      if (run.id !== null) continue; // a stray file directly in the cell's folder isn't a run's
      for (const f of await listAll(`${uid}/${cell}/${run.name}`)) {
        if (f.id === null) continue;
        if (olderThanMs && (!f.created_at || Date.parse(f.created_at) > cutoff)) continue;
        paths.push(`${uid}/${cell}/${run.name}/${f.name}`);
      }
    }
  }
  for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
    const { error } = await bucket().remove(paths.slice(i, i + REMOVE_BATCH));
    if (error) throw new Error(error.message, { cause: error });
  }
  return paths.length;
}

/** Signed URLs for every file of a stored run, by file name. */
export async function signOutputs(o: SavedOutputs): Promise<Record<string, string>> {
  const paths = outputPaths(o);
  if (!paths.length) return {};
  const { data, error } = await bucket().createSignedUrls(paths, SIGNED_SECONDS);
  if (error) throw new Error(error.message, { cause: error });
  const urls: Record<string, string> = {};
  for (const row of data ?? []) if (row.signedUrl && row.path) urls[row.path.slice(o.dir.length + 1)] = row.signedUrl;
  return urls;
}

export function useOutputUrls(o: SavedOutputs | null | undefined) {
  return useSWR(o ? ["output-urls", o.dir] : null, () => signOutputs(o!), { revalidateOnFocus: false, dedupingInterval: (SIGNED_SECONDS - 300) * 1000 });
}

/** One stored file's bytes. */
export async function fetchOutput(o: SavedOutputs, name: string): Promise<Uint8Array> {
  const { data, error } = await bucket().download(outputPath(o.dir, name));
  if (error || !data) throw new Error(error?.message ?? "output download returned nothing", { cause: error ?? undefined });
  return new Uint8Array(await data.arrayBuffer());
}

/** Every file of a stored run (for the run archive). */
export async function fetchAllOutputs(o: SavedOutputs): Promise<Record<string, Uint8Array>> {
  const names = o.items.flatMap((i) => Object.values(i.files) as string[]);
  const pairs = await Promise.all(names.map(async (n) => [n, await fetchOutput(o, n)] as const));
  return Object.fromEntries(pairs);
}

/** Signed URLs for stored files anywhere in the user's outputs (the Figures page), by path; in batches. */
export async function signPaths(paths: readonly string[]): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  for (let i = 0; i < paths.length; i += 100) {
    const { data, error } = await bucket().createSignedUrls(paths.slice(i, i + 100), SIGNED_SECONDS);
    if (error) throw new Error(error.message, { cause: error });
    for (const row of data ?? []) if (row.signedUrl && row.path) urls[row.path] = row.signedUrl;
  }
  return urls;
}

// Server-side only: Find models, one search of Hugging Face's model index (public models, most
// downloaded first), with each model's task, library, size and whether it's gated. Used by the Models
// page and the Assistant's find_models tool (GET /api/lab/models).
import type { FoundModel } from "@/lib/lab/models";
export { MODEL_TASKS } from "@/lib/lab/models";

const EXPAND = ["downloads", "likes", "pipeline_tag", "library_name", "gated", "safetensors", "lastModified"];


export async function searchModels(q: string, task?: string | null, limit = 20, fetchImpl: typeof fetch = fetch): Promise<FoundModel[]> {
  const params = new URLSearchParams({ sort: "downloads", direction: "-1", limit: String(Math.min(Math.max(limit, 1), 50)) });
  if (q.trim()) params.set("search", q.trim().slice(0, 100));
  if (task) params.set("pipeline_tag", task);
  for (const e of EXPAND) params.append("expand[]", e);
  const res = await fetchImpl(`https://huggingface.co/api/models?${params}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  const list = (await res.json()) as Record<string, unknown>[];
  return list.flatMap((m): FoundModel[] => {
    if (typeof m.id !== "string") return [];
    const st = m.safetensors as { total?: unknown } | undefined;
    return [{
      id: m.id,
      task: typeof m.pipeline_tag === "string" ? m.pipeline_tag : null,
      library: typeof m.library_name === "string" ? m.library_name : null,
      params: typeof st?.total === "number" ? st.total : null,
      downloads: typeof m.downloads === "number" ? m.downloads : 0,
      likes: typeof m.likes === "number" ? m.likes : 0,
      gated: m.gated === true || m.gated === "auto" || m.gated === "manual",
      modified: typeof m.lastModified === "string" ? m.lastModified : null,
    }];
  });
}

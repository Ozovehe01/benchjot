"use client";
// The model lab from the browser: the app's /api/lab routes, as the Assistant's model tools call them
// (lib/ai/agent.ts ModelLab). Each throws with the route's own words for the user.
import type { ModelLab } from "@/lib/ai/agent";
import type { FoundModel, LabEntry } from "./models";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, ...(init?.body ? { headers: { "content-type": "application/json" } } : {}) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(typeof data.error === "string" && data.error ? data.error : "That didn’t work. Try again.");
  return data;
}
const post = <T>(url: string, body: unknown) => call<T>(url, { method: "POST", body: JSON.stringify(body) });

export const modelLab: ModelLab = {
  find: async (query, task) => (await call<{ models: FoundModel[] }>(`/api/lab/models?${new URLSearchParams({ q: query, ...(task ? { task } : {}) })}`)).models,
  list: async () => (await call<{ entries: LabEntry[] }>("/api/lab")).entries,
  get: (repo) => post<{ path: string; bytes: number }>("/api/lab/get", { repo }),
  try: (e, prompt) => post<{ reply: string | null; error: string | null }>("/api/lab/try", { path: e.path, kind: e.kind, base: e.base || undefined, prompt }),
  download: async (e) => (await post<{ url: string }>("/api/lab/download", { path: e.path, kind: e.kind })).url,
  push: (e, repo, isPrivate) => post<{ repo: string; url: string }>("/api/lab/push", { path: e.path, kind: e.kind, base: e.base || undefined, generates: e.generates, repo, private: isPrivate }),
};

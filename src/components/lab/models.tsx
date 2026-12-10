"use client";
// Models: every model in the user's lab storage (/lab on the server), found by what it is (a LoRA
// adapter, a transformers model, GGUF, ONNX, scikit-learn, …). Each one can be tried with a prompt
// (text-generation models, on a GPU), loaded in a cell (Copy code), or downloaded straight from the
// lab over a short-lived private link. The lab fills as cells save there: trainer output_dir or
// save_pretrained under /lab.
import { AccountLink } from "../app/account-link";
import { useCallback, useEffect, useState } from "react";
import { canTry, folderOf, formatParams, labSize, hubLoad, KIND_LABEL, loadCode, MODEL_TASKS, nameOf, repoNameFor, taskName, validRepoName, type FoundModel, type LabEntry } from "@/lib/lab/models";
import { listDate } from "@/lib/ui/format";
import {
  Button,
  Column,
  FIELD,
  IconChevron,
  IconCopy,
  IconDownload,
  IconPlay,
  IconSearch,
  IconUpload,
  Notice,
  TextButton,
  TopBar,
  Working,
} from "../ui";

const size = labSize;

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; offer?: string };
  if (!res.ok)
    // `offer`: what the screen can suggest with the words ("hf": Connect Hugging Face).
    throw Object.assign(new Error(typeof data.error === "string" && data.error ? data.error : "That didn’t work. Try again."), { offer: typeof data.offer === "string" ? data.offer : undefined });
  return data;
}

export function ModelsLibrary() {
  const [entries, setEntries] = useState<LabEntry[] | null>(null);
  /** Why the lab couldn't be read: the server's own words (a limit, say), else a connection problem. */
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/lab", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as { entries?: LabEntry[]; error?: string; code?: string };
      if (!res.ok) throw new Error(data.code === "notice" && data.error ? data.error : "Couldn’t read your lab. Check your connection and try again.");
      setEntries(data.entries ?? []);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn’t read your lab. Check your connection and try again.");
    }
  }, []);
  useEffect(() => void load(), [load]);
  const models = (entries ?? []).filter((e) => e.kind !== "folder");
  const folders = (entries ?? []).filter((e) => e.kind === "folder");

  return (
    <Column className="pb-20">
      <TopBar
        right={
          <>
            {entries && <TextButton onClick={() => (setEntries(null), void load())}>Refresh</TextButton>}
            <AccountLink />
          </>
        }
      />
      <header className="mt-2 lg:mt-8">
        <h1 className="text-[34px] font-normal leading-none tracking-[-0.02em] lg:text-[40px]">Models</h1>
        <p className="mt-2.5 text-sm text-muted">Your lab, and every public model on Hugging Face.</p>
      </header>

      <FindModels onGot={() => (setEntries(null), void load())} />

      {error && (
        <Notice
          className="mt-6"
          actions={[{ label: "Try again", onClick: () => void load() }]}
        >
          {error}
        </Notice>
      )}
      {!entries && !error && (
        <Working
          label="Loading…"
          className="mt-6"
        />
      )}

      {entries && models.length === 0 && (
        <div className="card mt-3 min-w-0 px-5 py-5 text-sm text-muted">
          <p>No models yet.</p>
          <pre className="mt-3 overflow-x-auto rounded-lg bg-tint px-3 py-2.5 font-mono text-[12px] leading-relaxed text-fg">{`import os
lab = os.environ["BJ_LAB"]
model.save_pretrained(lab + "/my-model")`}</pre>
        </div>
      )}

      {entries && <h2 className="eyebrow mt-10">In your lab</h2>}
      {models.length > 0 && (
        <ul className="mt-3 flex flex-col gap-3" aria-label="Your models">
          {models.map((e) => (
            <ModelCard key={e.path} entry={e} />
          ))}
        </ul>
      )}

      {folders.length > 0 && (
        <section aria-label="Other folders" className="mt-10">
          <h2 className="eyebrow mb-3">Other folders</h2>
          <ul className="card divide-y divide-line">
            {folders.map((f) => (
              <li
                key={f.path}
                className="flex items-center justify-between px-4 py-3 text-sm sm:px-5"
              >
                <span className="truncate font-mono">{f.path}</span>
                <span className="shrink-0 text-xs tabular-nums text-faint">
                  {size(f.size)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Column>
  );
}

function ModelCard({ entry: e }: { entry: LabEntry }) {
  /** The panel open under the card: trying the model, or pushing it to Hugging Face. */
  const [panel, setPanel] = useState<"try" | "push" | null>(null);
  const open = panel === "try";
  const toggle = (p: "try" | "push") => setPanel((now) => (now === p ? null : p));
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const tryable = canTry(e);

  const copy = () =>
    void navigator.clipboard?.writeText(loadCode(e)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  const download = async () => {
    setBusy("Preparing…");
    setProblem(null);
    try {
      const { url } = await postJson<{ url: string }>("/api/lab/download", {
        path: e.path,
        kind: e.kind,
      });
      setLink(url);
      window.location.assign(url);
    } catch (err) {
      setProblem(
        err instanceof Error
          ? err.message
          : "The download couldn’t be prepared.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="card px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-[15px] font-medium text-fg"
            title={e.path}
          >
            {nameOf(e.path)}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-faint">
            {KIND_LABEL[e.kind]}
            {e.base
              ? ` · ${e.kind === "lora" ? "on " : ""}${e.base}`
              : ""} · {size(e.size)} · {listDate(e.modified)}
            {folderOf(e.path) && folderOf(e.path) !== "models" && (
              <span className="font-mono"> · {folderOf(e.path)}/</span>
            )}
          </p>
        </div>
        {/* The app's rule: one filled action (Try it), the rest as text buttons. */}
        <div className="flex shrink-0 items-center gap-x-3 sm:gap-x-4">
          {tryable && (
            <Button variant="soft" size="sm" onClick={() => toggle("try")} aria-expanded={open}>
              {open ? "Hide" : <><IconPlay className="size-3.5" /> Try it</>}
            </Button>
          )}
          <TextButton onClick={copy} title={loadCode(e)}>
            <IconCopy className="hidden size-4 sm:block" /> {copied ? "Copied" : <><span className="sm:hidden">Code</span><span className="hidden sm:inline">Copy code</span></>}
          </TextButton>
          <TextButton onClick={() => void download()} disabled={!!busy}>
            <IconDownload className="hidden size-4 sm:block" /> Download
          </TextButton>
          <TextButton onClick={() => toggle("push")} aria-expanded={panel === "push"} strong={panel === "push"} title="Push to Hugging Face" aria-label="Push to Hugging Face">
            <IconUpload className="hidden size-4 sm:block" /> <span className="sm:hidden">HF</span><span className="hidden sm:inline">Hugging Face</span>
          </TextButton>
        </div>
      </div>
      {busy && <Working label={busy} className="mt-3" />}
      {problem && <Notice className="mt-3">{problem}</Notice>}
      {link && !busy && (
        <p className="mt-3 text-xs text-muted">
          <a href={link} className="underline underline-offset-4">
            Download link
          </a>{" "}
          · valid 30 min
        </p>
      )}
      {open && tryable && <TryBox entry={e} />}
      {panel === "push" && <PushBox entry={e} />}
    </li>
  );
}

/** A prompt box that runs the model on a GPU and shows its reply; each try is one of the day's GPU runs. */
function TryBox({ entry: e }: { entry: LabEntry }) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<
    {
      prompt: string;
      reply: string | null;
      error?: string | null;
      ms?: number;
    }[]
  >([]);
  const send = async () => {
    const p = prompt.trim();
    if (!p) return;
    setBusy(true);
    try {
      const r = await postJson<{
        reply: string | null;
        error: string | null;
        ms: number;
      }>("/api/lab/try", {
        path: e.path,
        kind: e.kind,
        base: e.base || undefined,
        prompt: p,
      });
      setTurns((t) => [
        ...t,
        { prompt: p, reply: r.reply, error: r.error, ms: r.ms },
      ]);
      setPrompt("");
    } catch (err) {
      setTurns((t) => [
        ...t,
        {
          prompt: p,
          reply: null,
          error: err instanceof Error ? err.message : "It didn’t run.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-xs text-faint">
        T4 GPU · 1 GPU run per try
      </p>
      {turns.map((t, i) => (
        <div key={i} className="mt-3 text-sm">
          <p className="text-muted">
            <span className="text-faint">You: </span>
            {t.prompt}
          </p>
          {t.reply !== null ? (
            <p className="mt-1.5 whitespace-pre-wrap rounded-lg bg-tint px-3 py-2 text-fg">
              {t.reply || "(empty)"}
            </p>
          ) : (
            <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-tint px-3 py-2 font-mono text-[12px] text-fail">
              {t.error || "No reply."}
            </pre>
          )}
          {t.ms !== undefined && (
            <p className="mt-1 text-xs tabular-nums text-faint">
              {(t.ms / 1000).toFixed(1)} s
            </p>
          )}
        </div>
      ))}
      <form
        className="mt-3 flex gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          void send();
        }}
      >
        <input
          value={prompt}
          onChange={(ev) => setPrompt(ev.target.value)}
          placeholder="Prompt"
          aria-label="Prompt"
          className={FIELD}
          disabled={busy}
        />
        <Button
          type="submit"
          disabled={busy || !prompt.trim()}
          className="shrink-0"
        >
          {busy ? "Running…" : "Send"}
        </Button>
      </form>
      {busy && (
        <Working label="Generating…" className="mt-3" />
      )}
    </div>
  );
}

/**
 * Push to Hugging Face: the repo's name (the model's, by default) and whether it's private (by default
 * it is), then one tap; the model goes up with a model card saying how to load it. Without a
 * connection, or one from before uploads, it offers to connect Hugging Face.
 */
function PushBox({ entry: e }: { entry: LabEntry }) {
  const [repo, setRepo] = useState(() => repoNameFor(e.path));
  const [isPrivate, setPrivate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ repo: string; url: string } | null>(null);
  const [problem, setProblem] = useState<{ text: string; offer?: string } | null>(null);
  const valid = validRepoName(repo);
  const push = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setDone(await postJson<{ repo: string; url: string }>("/api/lab/push", { path: e.path, kind: e.kind, base: e.base || undefined, generates: e.generates, repo, private: isPrivate }));
    } catch (err) {
      setProblem({ text: err instanceof Error ? err.message : "The upload didn’t finish.", offer: (err as { offer?: string }).offer });
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <div className="mt-4 border-t border-line pt-4 text-sm">
        <p className="text-muted">
          Pushed to{" "}
          <a href={done.url} target="_blank" rel="noreferrer" className="font-mono text-fg underline underline-offset-4">
            {done.repo}
          </a>
        </p>
      </div>
    );
  return (
    <form
      className="mt-4 border-t border-line pt-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        void push();
      }}
    >
      <label htmlFor={`repo-${e.path}`} className="text-xs text-faint">
        Repository
      </label>
      <div className="mt-1.5 flex gap-2">
        <input id={`repo-${e.path}`} value={repo} onChange={(ev) => setRepo(ev.target.value.trim())} className={FIELD} spellCheck={false} autoComplete="off" disabled={busy} aria-invalid={!valid} />
        <Button type="submit" className="shrink-0" disabled={!valid || busy} loading={busy}>
          Push
        </Button>
      </div>
      {!valid && <p className="mt-1.5 text-xs text-fail">Letters, digits, - _ . only</p>}
      <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-muted">
        <input type="checkbox" checked={isPrivate} onChange={(ev) => setPrivate(ev.target.checked)} disabled={busy} className="size-4 accent-[var(--fg)]" />
        Private
      </label>
      {busy && <Working label="Pushing…" className="mt-2" />}
      {problem && (
        <Notice className="mt-3" actions={problem.offer === "hf" ? [{ label: "Connect Hugging Face", onClick: () => window.location.assign("/api/hf/connect?next=%2Fmodels") }] : []}>
          {problem.text}
        </Notice>
      )}
    </form>
  );
}

const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

/** Find models: search Hugging Face (most downloaded first, by task), then Get one into the lab or copy the code that loads it from the Hub. */
function FindModels({ onGot }: { onGot: () => void }) {
  const [q, setQ] = useState("");
  const [task, setTask] = useState("");
  const [found, setFound] = useState<FoundModel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const search = async () => {
    if (!q.trim() && !task) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/lab/models?${new URLSearchParams({ q: q.trim(), ...(task ? { task } : {}) })}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as { models?: FoundModel[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Search failed. Try again.");
      setFound(data.models ?? []);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Search failed. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Find models" className="mt-6">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          void search();
        }}
      >
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search Hugging Face models</span>
          <IconSearch aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Hugging Face" className={`${FIELD} pl-10`} enterKeyHint="search" />
        </label>
        <div className="relative max-w-[38%] shrink-0">
          <select value={task} onChange={(e) => setTask(e.target.value)} aria-label="Task" className={`${FIELD} w-auto appearance-none pr-9`}>
            <option value="">Any task</option>
            {MODEL_TASKS.map((t) => (
              <option key={t} value={t}>
                {taskName(t)}
              </option>
            ))}
          </select>
          <IconChevron className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 rotate-90 text-faint" />
        </div>
      </form>
      {busy && <Working label="Searching…" className="mt-4" />}
      {problem && <Notice className="mt-4">{problem}</Notice>}
      {found && !busy && (
        <div className="mt-4">
          <div className="flex items-center justify-between">
            <h2 className="eyebrow">On Hugging Face</h2>
            <TextButton onClick={() => setFound(null)}>Clear</TextButton>
          </div>
          {found.length === 0 ? (
            <p className="mt-2 text-sm text-muted">Nothing found.</p>
          ) : (
            <ul className="card mt-1 divide-y divide-line" aria-label="Models on Hugging Face">
              {found.map((m) => (
                <FoundRow key={m.id} model={m} onGot={onGot} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function FoundRow({ model: m, onGot }: { model: FoundModel; onGot: () => void }) {
  const [state, setState] = useState<"idle" | "getting" | "got">("idle");
  const [problem, setProblem] = useState<{ text: string; offer?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const get = async () => {
    setState("getting");
    setProblem(null);
    try {
      await postJson<{ path: string }>("/api/lab/get", { repo: m.id });
      setState("got");
      onGot();
    } catch (err) {
      setState("idle");
      setProblem({ text: err instanceof Error ? err.message : "Get failed.", offer: (err as { offer?: string }).offer });
    }
  };
  const meta = [m.task && taskName(m.task), formatParams(m.params), `${count(m.downloads)} downloads`].filter(Boolean).join(" · ");
  return (
    <li className="px-4 py-3.5 sm:px-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <a href={`https://huggingface.co/${m.id}`} target="_blank" rel="noreferrer" className="block truncate text-[15px] font-medium text-fg hover:underline">
            {m.id}
          </a>
          <p className="mt-0.5 text-xs text-faint">
            {meta}
            {m.gated && <span className="text-muted"> · Gated</span>}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-4">
          <Button variant="soft" size="sm" onClick={() => void get()} disabled={state !== "idle"} loading={state === "getting"}>
            {state === "got" ? "In your lab" : "Get"}
          </Button>
          <TextButton
            onClick={() =>
              void navigator.clipboard?.writeText(hubLoad(m)).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
            }
            title={hubLoad(m)}
          >
            {copied ? "Copied" : "Copy code"}
          </TextButton>
        </div>
      </div>
      {state === "getting" && <Working label="Copying into your lab…" className="mt-2" />}
      {problem && (
        <Notice className="mt-2" actions={problem.offer === "hf" ? [{ label: "Connect Hugging Face", onClick: () => window.location.assign("/api/hf/connect?next=%2Fmodels") }] : []}>
          {problem.text}
        </Notice>
      )}
    </li>
  );
}

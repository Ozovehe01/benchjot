// What the agent is told about its own resources at each step (the "system" tool of the ML-engineering
// harness study, 2609.40303: without it, agents misjudged what they had left). Counts only.
import { GPU_RUNS } from "@/config/app";
import { aiPerDay } from "@/lib/ai/budget";
import { AGENT_PATIENCE } from "@/lib/ai/agent";
import type { Session } from "./session";

/** my_usage's counts this line reads (see the usage_extra migration). */
export interface UsageCounts {
  ai_own_24h?: number | null;
  ai_extra_per_day?: number | null;
  server_runs_24h?: number | null;
  gpu_extra_per_day?: number | null;
}

/** One line: the step this is, AI requests and GPU runs left today. */
export function statusLine(u: UsageCounts | null, step: number): string {
  const parts = [`Status: step ${step} of at most ${AGENT_PATIENCE.maxSteps} for this request`];
  if (u) {
    const aiLeft = Math.max(0, aiPerDay(u.ai_extra_per_day) - (u.ai_own_24h ?? 0));
    const gpuLeft = Math.max(0, (u.gpu_extra_per_day ?? GPU_RUNS.perDay) - (u.server_runs_24h ?? 0));
    parts.push(`${aiLeft} of the user's AI requests left today (each step uses one)`, `${gpuLeft} of ${u.gpu_extra_per_day ?? GPU_RUNS.perDay} GPU runs left today (an hour of GPU limit counts one)`);
  }
  return `${parts.join("; ")}.`;
}

/** The status line for this account now; without the counts when they can't be read. */
export async function agentStatus(session: Session, step: number): Promise<string> {
  const u = await Promise.resolve(session.db.rpc("my_usage")).then(
    (r) => (r.data ?? null) as UsageCounts | null,
    () => null,
  );
  return statusLine(u, step);
}


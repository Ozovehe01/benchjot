// The Status line the agent reads at each step: where it stands and what it has left.
import { describe, expect, it } from "vitest";
import { statusLine } from "@/lib/server/agent-status";
import { agentRules } from "@/lib/ai/agent";

describe("the agent's status line", () => {
  it("says the step and what's left of the day's AI requests and GPU runs", () => {
    expect(statusLine({ ai_own_24h: 30, server_runs_24h: 3 }, 2)).toBe("Status: step 2 of at most 40 for this request; 40 of the user's AI requests left today (each step uses one); 7 of 10 GPU runs left today (an hour of GPU limit counts one).");
  });
  it("counts a larger allowance, never below zero, and says only the step without counts", () => {
    expect(statusLine({ ai_own_24h: 100, ai_extra_per_day: 137, server_runs_24h: 12 }, 1)).toMatch(/37 of the user's AI requests left today.*0 of 10 GPU runs left/);
    expect(statusLine(null, 5)).toBe("Status: step 5 of at most 40 for this request.");
  });
  it("is explained in the rules, with the self-reflection on failures", () => {
    const rules = agentRules("python");
    expect(rules).toMatch(/results end with a Status line/);
    expect(rules).toMatch(/When a run fails, first say in one line what caused it/);
  });
});

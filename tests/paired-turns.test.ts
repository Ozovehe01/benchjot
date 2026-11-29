import { describe, expect, it, vi } from "vitest";
// The server's Supabase client is never used here, only imported.
vi.mock("@/lib/server/session", () => ({ apiError: () => new Response(), jsonError: () => new Response() }));
import { pairedMessages, pairedTurn, thinkingRefusedAt, withoutThinkingFrom } from "@/lib/server/llm";

// The conversation that failed on 27 Nov 2026 (400: "`code_execution` tool use … without a corresponding
// `code_execution_tool_result` block"): the Assistant's turn made an app tool call and started a
// code_execution that never ran, and every later step sent that turn back.
describe("server-side calls without a result are not sent back", () => {
  const stuck = [
    { type: "tool_use", id: "toolu_1", name: "add_cell", input: {} },
    { type: "server_tool_use", id: "srvtoolu_1", name: "code_execution", input: { code: "x" } },
  ];

  it("drops the unanswered server call and keeps the app's own call", () => {
    expect(pairedTurn(stuck)).toEqual([stuck[0]]);
  });

  it("keeps a server call with its result, and drops a result without its call", () => {
    const done = [
      { type: "server_tool_use", id: "srvtoolu_2", name: "web_search", input: {} },
      { type: "web_search_tool_result", tool_use_id: "srvtoolu_2", content: [] },
      { type: "code_execution_tool_result", tool_use_id: "srvtoolu_9", content: {} },
      { type: "text", text: "Found it." },
    ];
    expect(pairedTurn(done)).toEqual([done[0], done[1], done[3]]);
  });

  it("repairs the stuck conversation, so Try again works", () => {
    const messages = [
      { role: "user" as const, content: [{ type: "text" as const, text: "go" }] },
      { role: "assistant" as const, content: stuck as never },
      { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "toolu_1", content: "ok" }] },
    ];
    const fixed = pairedMessages(messages);
    expect(fixed[1]!.content).toEqual([stuck[0]]);
    expect(fixed[2]).toBe(messages[2]);
  });

  it("drops an assistant turn left with nothing", () => {
    const only = [{ role: "assistant" as const, content: [stuck[1]] as never }];
    expect(pairedMessages(only)).toEqual([]);
  });
});

// 28 Nov 2026: a deploy changed the system prompt while a request was running, and Claude refused the
// reasoning it had kept from before (400 "Invalid `signature` in `thinking` … The `system` prompt differs").
describe("a refused reasoning block is dropped and the request made again", () => {
  const msgs = [
    { role: "user" as const, content: [{ type: "text" as const, text: "go" }] },
    { role: "assistant" as const, content: [{ type: "thinking", thinking: "a", signature: "s1" }, { type: "tool_use", id: "t1", name: "run_cell", input: {} }] as never },
    { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "t1", content: "ok" }] },
    { role: "assistant" as const, content: [{ type: "thinking", thinking: "b", signature: "s2" }] as never },
  ];
  it("drops thinking from the named message on, keeps the calls, and a turn left empty goes", () => {
    const out = withoutThinkingFrom(msgs, 1);
    expect(out).toHaveLength(3);
    expect(out[1]!.content).toEqual([{ type: "tool_use", id: "t1", name: "run_cell", input: {} }]);
    expect(withoutThinkingFrom(msgs, 3)[1]).toBe(msgs[1]);
  });
  it("recognises the error, and the message it names", async () => {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const err = new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "messages.13.content.0: Invalid `signature` in `thinking` block. The `system` prompt differs from the one this block was created with." } }, undefined, new Headers());
    expect(thinkingRefusedAt(err)).toBe(13);
    expect(thinkingRefusedAt(new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "prompt is too long" } }, undefined, new Headers()))).toBeNull();
  });
});

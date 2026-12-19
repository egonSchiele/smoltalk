// How a request's max_tokens is chosen and sent, and a web search that fails.

import { afterEach, describe, expect, it, vi } from "vitest";
import { textSync } from "../functions.js";
import { userMessage } from "../classes/message/index.js";
import type { SmolConfig } from "../types.js";
import { WIRES, jsonFetch, streamingFetch } from "./wireFakes.js";

afterEach(() => vi.unstubAllGlobals());

const anthropic = WIRES.find((wire) => wire.name === "anthropic")!;
const base = { ...anthropic.config, messages: [userMessage("hi")] };

describe("a thinking budget and max_tokens", () => {
  const sent = async (config: Partial<SmolConfig>) => {
    const reply = { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } };
    const { fetch, requests } = jsonFetch(() => ({ body: reply }));
    vi.stubGlobal("fetch", fetch);
    await textSync({ ...base, model: "claude-haiku-4-5", ...config });
    return requests[0];
  };

  it("with no cap, leaves the answer its default on top of the budget", async () => {
    const request = await sent({ reasoningEffort: "high" });
    expect(request.thinking.budget_tokens).toBe(10000);
    expect(request.max_tokens).toBe(14096);
  });

  it("lowers the budget to fit the caller's cap, and never raises the cap", async () => {
    const request = await sent({ reasoningEffort: "high", maxTokens: 8000 });
    expect(request.max_tokens).toBe(8000);
    expect(request.thinking.budget_tokens).toBe(7000);
  });

  it("keeps a budget that already fits", async () => {
    const request = await sent({ thinking: { enabled: true, budgetTokens: 2000 }, maxTokens: 8000 });
    expect(request.thinking.budget_tokens).toBe(2000);
  });

  it("sends no thinking when the cap has no room for the smallest budget", async () => {
    const request = await sent({ reasoningEffort: "low", maxTokens: 1100 });
    expect(request.max_tokens).toBe(1100);
    expect(request).not.toHaveProperty("thinking");
  });
});

it("streams a sync call whose max_tokens the SDK refuses to send unstreamed", async () => {
  vi.stubGlobal("fetch", streamingFetch(anthropic.streamBody([{ text: "Hello" }], "finished"), "finished"));
  const result = await textSync({ ...base, maxTokens: 64000 });
  expect(result).toMatchObject({
    success: true,
    value: { output: "Hello", stopReason: "stop", usage: { inputTokens: 10, outputTokens: 5 } },
  });
});

it("a web search that failed does not fail the reply", async () => {
  const content = [
    { type: "server_tool_use", id: "s", name: "web_search", input: { query: "q" } },
    {
      type: "web_search_tool_result",
      tool_use_id: "s",
      content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" },
    },
    { type: "text", text: "I could not search." },
  ];
  const usage = { input_tokens: 1, output_tokens: 1 };
  vi.stubGlobal("fetch", jsonFetch(() => ({ body: { stop_reason: "end_turn", content, usage } })).fetch);
  const result = await textSync({ ...base, hostedTools: ["web_search"] });
  expect(result).toMatchObject({
    success: true,
    value: { output: "I could not search.", hostedToolResults: [{ queries: ["q"] }] },
  });
});

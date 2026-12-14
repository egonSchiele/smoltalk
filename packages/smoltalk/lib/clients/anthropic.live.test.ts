/**
 * Real-API smoke tests for the Anthropic provider.
 * Runs only with ANTHROPIC_API_KEY set, via `pnpm test:live`.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { liveProviderSuite } from "./liveTestHelpers.js";
import { text, textStream } from "../functions.js";
import {
  SystemMessage,
  assistantMessage,
  toolMessage,
  userMessage,
  type Message,
} from "../classes/message/index.js";
import type { PromptResult, SmolConfig } from "../types.js";

liveProviderSuite({
  name: "Anthropic",
  envKey: "ANTHROPIC_API_KEY",
  model: "claude-haiku-5-5",
  thinkingModel: "claude-sonnet-4-6",
  // Haiku 5.5 thinks by default (smoltalk sends no thinking param unless asked),
  // and its thinking counts against max_tokens. 500 could run out before the
  // tool call or the JSON.
  maxTokens: 4000,
});

const haveKey = Boolean(process.env.ANTHROPIC_API_KEY);

describe.runIf(haveKey).concurrent("Anthropic - prompt caching", () => {
  it(
    "writes a cache on first call and reads it on second call",
    { timeout: 60_000 },
    async () => {
      // Haiku 5.5's minimum cacheable prefix is 512 tokens — below that,
      // Anthropic silently declines to cache (cache_creation stays 0, no error).
      // 150 repeats is ~1,200 tokens with Haiku 5.5's tokenizer, comfortably
      // over the floor. A per-run nonce
      // makes the cached prefix unique so a warm cache from a recent CI run
      // can't turn this first call into a read instead of a creation.
      const nonce = Math.random().toString(36).slice(2);
      const longSystem =
        `Session ${nonce}. ` + "You are a helpful assistant. ".repeat(150);

      const r1 = await text({
        model: "claude-haiku-5-5",
        messages: [new SystemMessage(longSystem), userMessage("hi")],
      });
      expect(r1.success).toBe(true);
      if (!r1.success) throw new Error("first call failed");
      expect(r1.value.usage?.cacheCreationInputTokens ?? 0).toBeGreaterThan(0);

      const r2 = await text({
        model: "claude-haiku-5-5",
        messages: [new SystemMessage(longSystem), userMessage("again")],
      });
      expect(r2.success).toBe(true);
      if (!r2.success) throw new Error("second call failed");
      expect(r2.value.usage?.cachedInputTokens ?? 0).toBeGreaterThan(0);
    },
  );
});

// reasoningSummary adds `display: "summarized"` to the thinking param on
// every Claude model. Older models already default to it, and must still
// accept the field. Opus 4.7 and later default to "omitted": without the
// option, Opus 4.7 returned a thinking block with empty text (checked
// 2026-12-02). Haiku 4.5 is the oldest thinking model the API still
// serves; claude-3-7-sonnet-latest was retired on 2026-02-19.
describe.runIf(haveKey).concurrent("Anthropic - reasoning summary", () => {
  const prompt =
    "Three friends split a bill. Ana pays twice what Ben pays, and Cal pays $6 more than Ben. " +
    "The bill is $46. How much does each pay? Answer with the three amounts only.";

  const cases: { model: string; thinking?: { enabled: true; budgetTokens: number }; reasoningEffort?: "high" }[] = [
    { model: "claude-haiku-4-5-20251001", thinking: { enabled: true, budgetTokens: 2048 } },
    { model: "claude-sonnet-4-6", reasoningEffort: "high" },
    { model: "claude-opus-4-7", reasoningEffort: "high" },
    { model: "claude-opus-5-5" },
  ];

  for (const testCase of cases) {
    it(`${testCase.model} accepts display and returns its reasoning`, { timeout: 120_000 }, async () => {
      const result = await text({
        model: testCase.model,
        thinking: testCase.thinking,
        reasoningEffort: testCase.reasoningEffort,
        reasoningSummary: true,
        maxTokens: 8000,
        messages: [userMessage(prompt)],
      });
      if (!result.success) {
        throw new Error(result.error);
      }
      expect(result.value.reasoning?.length ?? 0).toBeGreaterThan(0);
    });
  }
});

// A reply with thinking around a hosted web search must go back exactly as
// it came, or the API refuses the next request in the tool loop ("thinking
// or redacted_thinking blocks in the latest assistant message cannot be
// modified"). The model picks the order of its blocks, so each run skips,
// saying so, when the first reply has no kept content and tool call.
describe.runIf(haveKey)("Anthropic - hosted web search with thinking goes back", () => {
  const model = "claude-opus-5-5";
  const lookup = {
    name: "lookup",
    description: "Read a web page.",
    schema: z.object({ url: z.string() }),
  };
  const opening: Message[] = [
    new SystemMessage(
      "Search the web, think about the results after each search, then call lookup " +
        "with the URL of the best page. Do not answer before calling lookup.",
    ),
    userMessage("Which universities in Minnesota offer a master's degree in robotics?"),
  ];

  /** One request, through `textSync` or `textStream`. */
  async function ask(streamed: boolean, config: Partial<SmolConfig>): Promise<PromptResult> {
    const full = {
      model,
      reasoningEffort: "high",
      hostedTools: ["web_search"],
      tools: [lookup],
      maxTokens: 16000,
      ...config,
    } as SmolConfig;
    if (!streamed) {
      const result = await text(full);
      if (!result.success) throw new Error(result.error);
      return result.value;
    }
    for await (const chunk of textStream(full)) {
      if (chunk.type === "done") return chunk.result;
      if (chunk.type === "error" || chunk.type === "timeout") throw new Error(chunk.error);
    }
    throw new Error("the stream ended without a done chunk");
  }

  for (const streamed of [false, true]) {
    const path = streamed ? "textStream" : "textSync";
    it(`${path}: the reply goes back in every follow-up request`, { timeout: 600_000 }, async (context) => {
      const first = await ask(streamed, { messages: opening });
      const record = first.reasoningRecord;
      const order = (record?.anthropicContent as { type: string }[] | undefined)?.map((block) => block.type);
      console.log(`${path}: first reply's blocks: ${order?.join(", ") ?? "no kept content"}`);
      if (record?.format !== "anthropicContent" || first.toolCalls.length === 0) {
        context.skip(`${path}: the model's reply had no kept content and tool call, so nothing was checked`);
      }

      const reply = (toolCalls: PromptResult["toolCalls"]) =>
        assistantMessage(first.output, { toolCalls, thinkingBlocks: first.thinkingBlocks, reasoning: record });
      const answers = first.toolCalls.map((toolCall) =>
        toolMessage("The page lists an M.S. in Robotics.", { tool_call_id: toolCall.id, name: toolCall.name }),
      );
      const afterTool = [...opening, reply(first.toolCalls), ...answers];

      await ask(streamed, { messages: afterTool });
      // A handoff's tool call removed from the message, as agency-lang does.
      await ask(streamed, { messages: [...opening, reply([]), userMessage("Go on.")] });
      // The same history sent to another Claude model.
      await ask(streamed, { messages: afterTool, model: "claude-sonnet-5-5" });
      // A request with no web search tool, as an agency-lang handoff to a
      // plain agent sends.
      await ask(streamed, { messages: afterTool, hostedTools: [] });
      // A later turn, where the kept reply is no longer the latest. The API
      // refuses the rebuilt form here too (checked 2026-12-02), so the list
      // goes back for every message, not only the latest.
      await ask(streamed, {
        messages: [
          ...afterTool,
          assistantMessage("The University of Minnesota offers one."),
          userMessage("Thanks. Which city is it in?"),
        ],
      });
    });
  }
});

/**
 * Real-API smoke tests for the Anthropic provider.
 * Runs only with ANTHROPIC_API_KEY set, via `pnpm test:live`.
 */
import { describe, it, expect } from "vitest";
import { liveProviderSuite } from "./liveTestHelpers.js";
import { text } from "../functions.js";
import {
  SystemMessage,
  userMessage,
} from "../classes/message/index.js";

liveProviderSuite({
  name: "Anthropic",
  envKey: "ANTHROPIC_API_KEY",
  model: "claude-haiku-4-5-20251001",
  thinkingModel: "claude-sonnet-4-6",
});

const haveKey = Boolean(process.env.ANTHROPIC_API_KEY);

describe.runIf(haveKey).concurrent("Anthropic - prompt caching", () => {
  it(
    "writes a cache on first call and reads it on second call",
    { timeout: 60_000 },
    async () => {
      // Haiku 4.5's minimum cacheable prefix is 4096 tokens — below that,
      // Anthropic silently declines to cache (cache_creation stays 0, no error).
      // 800 repeats is ~4800 tokens, comfortably over the floor. A per-run nonce
      // makes the cached prefix unique so a warm cache from a recent CI run
      // can't turn this first call into a read instead of a creation.
      const nonce = Math.random().toString(36).slice(2);
      const longSystem =
        `Session ${nonce}. ` + "You are a helpful assistant. ".repeat(800);

      const r1 = await text({
        model: "claude-haiku-4-5-20251001",
        messages: [new SystemMessage(longSystem), userMessage("hi")],
      });
      expect(r1.success).toBe(true);
      if (!r1.success) throw new Error("first call failed");
      expect(r1.value.usage?.cacheCreationInputTokens ?? 0).toBeGreaterThan(0);

      const r2 = await text({
        model: "claude-haiku-4-5-20251001",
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

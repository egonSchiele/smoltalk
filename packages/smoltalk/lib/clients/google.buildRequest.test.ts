import { describe, it, expect } from "vitest";
import { SmolGoogle, geminiSupportsToolCirculation } from "./google.js";
import { userMessage } from "../classes/message/index.js";
import { z } from "zod";

function build(model: string, config: any) {
  const client = new SmolGoogle({
    model,
    apiKey: { google: "test-key" },
    messages: [],
  } as any);
  return (client as any).buildRequest({
    model,
    messages: [userMessage("hi")],
    ...config,
  });
}

/** Like `build`, with the provider set, which the registry lookup behind
 *  `reasoningSummary` needs. */
function buildForGoogle(model: string, config: any) {
  const client = new SmolGoogle({
    model,
    provider: "google",
    apiKey: { google: "test-key" },
    messages: [],
  } as any);
  return (client as any).buildRequest({
    model,
    messages: [userMessage("hi")],
    ...config,
  });
}

const addTool = {
  name: "add",
  description: "Adds two integers.",
  schema: z.object({ a: z.number(), b: z.number() }),
};

// Regression for egonSchiele/agency-lang#495. Verified against the live API:
// Gemini 3+ can combine built-in web search with function calling only with
// includeServerSideToolInvocations; Gemini 2.5 and earlier cannot combine them
// at all (both the flag and the raw combination 400).
describe("geminiSupportsToolCirculation", () => {
  it("true for Gemini 3+, false for 2.x, true for unknown", () => {
    expect(geminiSupportsToolCirculation("gemini-3-flash-preview")).toBe(true);
    expect(geminiSupportsToolCirculation("gemini-3-pro-preview")).toBe(true);
    expect(geminiSupportsToolCirculation("gemini-2.5-flash")).toBe(false);
    expect(geminiSupportsToolCirculation("gemini-2.5-pro")).toBe(false);
    expect(geminiSupportsToolCirculation("gemini-2.0-flash")).toBe(false);
    expect(geminiSupportsToolCirculation("some-future-model")).toBe(true);
  });
});

describe("SmolGoogle.buildRequest — maxTokens", () => {
  it("sends maxTokens as maxOutputTokens", () => {
    const req = build("gemini-3-flash-preview", { maxTokens: 300 });
    expect(req.config.maxOutputTokens).toBe(300);
  });

  it("sets no maxOutputTokens when maxTokens is not set", () => {
    const req = build("gemini-3-flash-preview", {});
    expect(req.config.maxOutputTokens).toBeUndefined();
  });
});

describe("SmolGoogle.buildRequest — thinking config", () => {
  it("requests thought summaries (includeThoughts) when thinking is enabled", () => {
    const req = build("gemini-3-flash-preview", {
      thinking: { enabled: true, budgetTokens: 2000 },
    });
    expect(req.config.thinkingConfig?.includeThoughts).toBe(true);
    expect(req.config.thinkingConfig?.thinkingBudget).toBe(2000);
  });

  it("enables includeThoughts even without an explicit budget", () => {
    const req = build("gemini-3-flash-preview", { thinking: { enabled: true } });
    expect(req.config.thinkingConfig?.includeThoughts).toBe(true);
    expect(req.config.thinkingConfig?.thinkingBudget).toBeUndefined();
  });

  it("maps reasoningEffort to a budget on a budget-based model when thinking is off", () => {
    const req = build("gemini-2.5-flash", { reasoningEffort: "medium" });
    expect(req.config.thinkingConfig?.thinkingBudget).toBe(8192);
    expect(req.config.thinkingConfig?.includeThoughts).toBeUndefined();
  });

  it("maps reasoningEffort to a thinkingLevel on a level-based model", () => {
    const req = build("gemini-4-argon", { reasoningEffort: "high" });
    expect(req.config.thinkingConfig?.thinkingLevel).toBe("HIGH");
    expect(req.config.thinkingConfig?.thinkingBudget).toBeUndefined();
  });

  it("adds the thinkingLevel to includeThoughts when thinking is on with no budget", () => {
    const req = build("gemini-4-argon", {
      thinking: { enabled: true },
      reasoningEffort: "low",
    });
    expect(req.config.thinkingConfig?.includeThoughts).toBe(true);
    expect(req.config.thinkingConfig?.thinkingLevel).toBe("LOW");
    expect(req.config.thinkingConfig?.thinkingBudget).toBeUndefined();
  });

  it("sends an explicit budget instead of a level when both are given", () => {
    const req = build("gemini-3.8-flash", {
      thinking: { enabled: true, budgetTokens: 2000 },
      reasoningEffort: "low",
    });
    expect(req.config.thinkingConfig?.thinkingBudget).toBe(2000);
    expect(req.config.thinkingConfig?.thinkingLevel).toBeUndefined();
  });

  it("falls back to a budget for a model the registry doesn't know", () => {
    const req = build("gemini-9-unknown", { reasoningEffort: "medium" });
    expect(req.config.thinkingConfig?.thinkingBudget).toBe(8192);
    expect(req.config.thinkingConfig?.thinkingLevel).toBeUndefined();
  });

  it("sets no thinkingConfig when neither thinking nor reasoningEffort is set", () => {
    const req = build("gemini-3-flash-preview", {});
    expect(req.config.thinkingConfig).toBeUndefined();
  });

  it("adds includeThoughts to the thinking config an effort builds", () => {
    const without = buildForGoogle("gemini-3-flash-preview", { reasoningEffort: "high" });
    const withSummary = buildForGoogle("gemini-3-flash-preview", {
      reasoningEffort: "high",
      reasoningSummary: true,
    });
    expect(withSummary.config.thinkingConfig).toEqual({
      ...without.config.thinkingConfig,
      includeThoughts: true,
    });
  });

  it("requests thought summaries for reasoningSummary alone", () => {
    const req = buildForGoogle("gemini-3-flash-preview", { reasoningSummary: true });
    expect(req.config.thinkingConfig).toEqual({ includeThoughts: true });
  });

  // Guard: gemini-2.0-flash has no `reasoning` field in the registry.
  it("leaves a model that does not think alone", () => {
    const without = buildForGoogle("gemini-2.0-flash", {});
    const withSummary = buildForGoogle("gemini-2.0-flash", { reasoningSummary: true });
    expect(withSummary.config.thinkingConfig).toEqual(without.config.thinkingConfig);
  });
});

describe("SmolGoogle.buildRequest — logprobs", () => {
  // The Gemini Developer API rejects logprobs outright — non-streamed returns
  // "400 Logprobs is not enabled for this model" on every model, and streaming
  // returns "400 LogProbs is not supported in streaming mode" (checked
  // 2026-09-26, @google/genai 2.10.0). So Google ignores the option, like
  // Anthropic, rather than sending a parameter that breaks the call.
  it("ignores the logprobs option, which the Developer API rejects", () => {
    const req = build("gemini-2.5-flash", { logprobs: { top: 3 } });
    expect(req.config).not.toHaveProperty("responseLogprobs");
    expect(req.config).not.toHaveProperty("logprobs");
    expect(JSON.stringify(req)).not.toContain("logprob");
  });
});

describe("SmolGoogle.buildRequest — web_search + function tools", () => {
  it("sets includeServerSideToolInvocations on Gemini 3+", () => {
    const { config } = build("gemini-3-flash-preview", {
      tools: [addTool],
      hostedTools: ["web_search"],
    });
    expect(config.toolConfig?.includeServerSideToolInvocations).toBe(true);
    const groups = config.tools as any[];
    expect(groups.some((g) => g.functionDeclarations)).toBe(true);
    expect(groups.some((g) => g.googleSearch)).toBe(true);
  });

  it("throws an actionable error on Gemini 2.5 (combination impossible)", () => {
    expect(() =>
      build("gemini-2.5-flash", {
        tools: [addTool],
        hostedTools: ["web_search"],
      }),
    ).toThrow(/cannot use the hosted web_search tool together with function tools/);
  });

  it("does not set toolConfig for function tools alone (any model)", () => {
    const { config } = build("gemini-2.5-flash", {
      tools: [addTool],
    });
    expect(config.toolConfig).toBeUndefined();
  });

  it("does not set toolConfig for web_search alone (any model)", () => {
    const { config } = build("gemini-2.5-flash", {
      hostedTools: ["web_search"],
    });
    expect(config.toolConfig).toBeUndefined();
    expect((config.tools as any[]).some((g) => g.googleSearch)).toBe(true);
  });
});

// Gemini's responseJsonSchema silently ignores `const` (verified live on
// gemini-3.5-flash-lite: a union of literals came back as free prose), but it
// honours `enum`. Zod emits `anyOf: [{type:"string", const:"a"}, ...]` for a
// union of literals, so the Google client must rewrite `const` to `enum` and
// collapse a same-typed anyOf-of-enums into one enum before sending.
describe("SmolGoogle.buildRequest — responseFormat literal unions", () => {
  it("rewrites a zod literal union to a single string enum", () => {
    const Mood = z.union([z.literal("idle"), z.literal("happy"), z.literal("sad")]);
    const req = build("gemini-3.5-flash-lite", {
      responseFormat: z.object({ response: Mood }),
    });
    expect(req.config.responseMimeType).toBe("application/json");
    const schema = req.config.responseJsonSchema as any;
    expect(schema.properties.response).toEqual({
      type: "string",
      enum: ["idle", "happy", "sad"],
    });
  });

  it("rewrites a lone literal to a one-value enum", () => {
    const req = build("gemini-3.5-flash-lite", {
      responseFormat: z.object({ kind: z.literal("expression") }),
    });
    const schema = req.config.responseJsonSchema as any;
    expect(schema.properties.kind).toEqual({ type: "string", enum: ["expression"] });
  });

  it("keeps a mixed-type anyOf as anyOf but still rewrites each const", () => {
    const req = build("gemini-3.5-flash-lite", {
      responseFormat: z.object({ v: z.union([z.literal("a"), z.literal(1)]) }),
    });
    const schema = req.config.responseJsonSchema as any;
    expect(schema.properties.v.anyOf).toEqual([
      { type: "string", enum: ["a"] },
      { type: "number", enum: [1] },
    ]);
  });
});

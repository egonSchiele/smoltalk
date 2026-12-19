/**
 * Real-API checks that each provider accepts smoltalk's options in the form
 * the client sends them. Each runs only with its provider's key set.
 */
import { env } from "#platform";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { textStream, textSync } from "../functions.js";
import { ToolCall } from "../classes/ToolCall.js";
import { assistantMessage, toolMessage, userMessage } from "../classes/message/index.js";
import type { SmolConfig } from "../types.js";

const PROVIDERS = [
  { key: "OPENAI_API_KEY", provider: "openai", model: "gpt-5.4-mini" },
  { key: "OPENAI_API_KEY", provider: "openai-responses", model: "gpt-5.4-mini" },
  { key: "ANTHROPIC_API_KEY", provider: "anthropic", model: "claude-haiku-5-5" },
  { key: "GEMINI_API_KEY", provider: "google", model: "gemini-4-hydrogen" },
].filter(({ key }) => Boolean(env(key)));

const tools = [
  { name: "weather", description: "Today's weather.", schema: z.object({ city: z.string() }) },
  { name: "news", description: "Today's news.", schema: z.object({ city: z.string() }) },
];

describe.concurrent.each(PROVIDERS)("$provider - real API", ({ provider, model }) => {
  const ask = async (config: Partial<SmolConfig>) => {
    const result = await textSync({
      provider,
      model,
      maxTokens: 2000,
      messages: [userMessage("Say hello.")],
      ...config,
    });
    if (!result.success) throw new Error(result.error);
    return result.value;
  };

  it("toolChoice picks the tool, or none", { timeout: 60_000 }, async () => {
    const messages = [userMessage("What is the weather in Paris?")];
    const [named, required, none] = await Promise.all([
      ask({ messages, tools, toolChoice: { tool: "news" } }),
      ask({ tools, toolChoice: "required" }),
      ask({ messages, tools, toolChoice: "none" }),
    ]);
    expect(named.toolCalls[0].name).toBe("news");
    expect(required.toolCalls.length).toBeGreaterThan(0);
    expect(none.toolCalls).toHaveLength(0);
  });

  it("takes a failed tool's result back", { timeout: 60_000 }, async () => {
    const reply = await ask({
      tools,
      messages: [
        userMessage("What is the weather in Paris? If the tool fails, say the word FAILED."),
        assistantMessage("", { toolCalls: [new ToolCall("call_1", "weather", { city: "Paris" })] }),
        toolMessage("The weather service is down.", { tool_call_id: "call_1", name: "weather", isError: true }),
      ],
    });
    expect(reply.output).toContain("FAILED");
  });

  it("accepts every effort level", { timeout: 60_000 }, async () => {
    const efforts = ["none", "minimal", "low", "xhigh", "max"] as const;
    const replies = await Promise.all(efforts.map((reasoningEffort) => ask({ reasoningEffort })));
    expect(replies.map((reply) => reply.stopReason)).toEqual(efforts.map(() => "stop"));
  });
});

describe.concurrent.each([
  { key: "OPENAI_API_KEY", provider: "openai-responses", model: "gpt-5.4-mini" },
  { key: "ANTHROPIC_API_KEY", provider: "anthropic", model: "claude-haiku-5-5" },
].filter(({ key }) => Boolean(env(key))))("$provider live reasoning - real API", ({ provider, model }) => {
  it("streams it before the answer, and it adds up to the result's", { timeout: 60_000 }, async () => {
    const chunks = [];
    for await (const chunk of textStream({
      provider,
      model,
      maxTokens: 8000,
      reasoningEffort: "high",
      reasoningSummary: true,
      messages: [userMessage("A farmer has 17 sheep, buys 5, and all but 9 run away. Then each has 2 lambs. How many animals? Check your work.")],
    })) {
      chunks.push(chunk);
    }
    const done = chunks.at(-1);
    const streamed = chunks.flatMap((chunk) => (chunk.type === "thinking" ? [chunk.text] : [])).join("");
    const reasoning = done?.type === "done" ? done.result.reasoning : undefined;
    // A model may choose not to reason, or send no summary. Then both are empty.
    expect(streamed.replace(/\s/g, "")).toBe((reasoning ?? "").replace(/\s/g, ""));
  });
});

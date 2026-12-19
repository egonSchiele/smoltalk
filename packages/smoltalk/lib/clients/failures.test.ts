// What a caller gets when a provider refuses or fails a request, checked
// through every client's own error handling.

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { textStream, textSync } from "../functions.js";
import { userMessage } from "../classes/message/index.js";
import {
  SmolContentPolicyError,
  SmolContextWindowExceededError,
  SmolError,
  SmolQuotaError,
  SmolRateLimitError,
} from "../smolError.js";
import type { SmolConfig } from "../types.js";
import { WIRES, jsonFetch, streamingFetch } from "./wireFakes.js";

afterEach(() => vi.unstubAllGlobals());

const configOf = (name: string) => WIRES.find((wire) => wire.name === name)!.config;
const openRouter: Partial<SmolConfig> = {
  provider: "openrouter",
  model: "z-ai/glm-5",
  apiKey: { openRouter: "k" },
};

async function errorFrom(config: Partial<SmolConfig>, status: number, body: unknown): Promise<SmolError> {
  vi.stubGlobal("fetch", jsonFetch(() => ({ status, body })).fetch);
  try {
    await textSync({ ...config, messages: [userMessage("hi")] } as SmolConfig);
  } catch (error) {
    return error as SmolError;
  }
  throw new Error("The call did not throw.");
}

const GEMINI_TOKEN_RATE =
  "You exceeded your current quota. Quota exceeded for metric: " +
  "generativelanguage.googleapis.com/generate_content_paid_tier_input_token_count, limit: 1000000. " +
  "Please retry in 21.5s.";

describe("error types", () => {
  it.each([
    ["openai", configOf("openai"), { error: { code: "context_length_exceeded", message: "Too long." } }],
    ["openai-responses", configOf("openai-responses"), { error: { code: "context_length_exceeded", message: "Too long." } }],
    ["anthropic", configOf("anthropic"), { error: { message: "prompt is too long: 250000 tokens > 200000 maximum" } }],
    ["google", configOf("google"), { error: { code: 400, message: "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576)." } }],
    ["openrouter", openRouter, { error: { code: 400, message: "This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens." } }],
    ["ollama", configOf("ollama"), { error: "the input length exceeds the context length" }],
  ])("%s: an overlong prompt is a context window error", async (_name, config, body) => {
    expect(await errorFrom(config, 400, body)).toBeInstanceOf(SmolContextWindowExceededError);
  });

  it.each([
    ["openai", configOf("openai"), 429, { error: { code: "insufficient_quota", message: "You exceeded your current quota." } }],
    ["openai-responses", configOf("openai-responses"), 429, { error: { code: "insufficient_quota", message: "You exceeded your current quota." } }],
    ["anthropic", configOf("anthropic"), 400, { error: { message: "Your credit balance is too low to access the Anthropic API." } }],
    ["openrouter", openRouter, 402, { error: { code: 402, message: "Insufficient credits" } }],
  ])("%s: used-up credit is a quota error", async (_name, config, status, body) => {
    expect(await errorFrom(config, status, body)).toBeInstanceOf(SmolQuotaError);
  });

  it("google: a per-minute token limit is a rate limit, with its wait", async () => {
    const error = await errorFrom(configOf("google"), 429, { error: { code: 429, message: GEMINI_TOKEN_RATE } });
    expect(error).toBeInstanceOf(SmolRateLimitError);
    expect(error.retryAfterMs).toBe(21500);
  });

  it("google: an output limit that is too high is not a context window error", async () => {
    const message = "max_output_tokens must not exceed the model limit of 65536";
    const error = await errorFrom(configOf("google"), 400, { error: { code: 400, message } });
    expect(error).toBeInstanceOf(SmolError);
    expect(error).not.toBeInstanceOf(SmolContextWindowExceededError);
  });

  it("google: a blocked prompt is a content policy error", async () => {
    const error = await errorFrom(configOf("google"), 200, { promptFeedback: { blockReason: "SAFETY" } });
    expect(error).toBeInstanceOf(SmolContentPolicyError);
  });

  it("openai-responses: a failed reply is an error, not an empty answer", async () => {
    const error = await errorFrom(configOf("openai-responses"), 200, {
      status: "failed",
      error: { code: "server_error", message: "The model broke." },
      output: [],
    });
    expect(error).toBeInstanceOf(SmolError);
    expect(error).toMatchObject({ message: "The model broke.", code: "server_error" });
  });
});

describe("refusals", () => {
  const REFUSAL = "I can't help with that.";
  const chat = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: null, refusal: REFUSAL } }] };
  const responses = {
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "refusal", refusal: REFUSAL }] }],
  };
  const anthropic = { stop_reason: "refusal", content: [{ type: "text", text: REFUSAL }], usage: { input_tokens: 1, output_tokens: 1 } };

  it.each([
    ["openai", chat],
    ["openai-responses", responses],
    ["anthropic", anthropic],
  ])("%s: the text is the output, and a strict call is not retried", async (name, body) => {
    const { fetch, requests } = jsonFetch(() => ({ body }));
    vi.stubGlobal("fetch", fetch);
    const result = await textSync({
      ...configOf(name),
      messages: [userMessage("hi")],
      responseFormat: z.object({ a: z.string() }),
      responseFormatOptions: { strict: true },
    });
    expect(result).toMatchObject({ success: true, value: { output: REFUSAL, stopReason: "content_filter" } });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["openai", `data: ${JSON.stringify({ choices: [{ delta: { refusal: REFUSAL }, finish_reason: "stop" }] })}\n\n`],
    [
      "openai-responses",
      [
        { type: "response.refusal.delta", output_index: 0, content_index: 0, delta: REFUSAL },
        { type: "response.completed", response: { status: "completed", output: [] } },
      ]
        .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
        .join(""),
    ],
  ])("%s: a streamed refusal reads the same", async (name, body) => {
    vi.stubGlobal("fetch", streamingFetch(body, "finished"));
    const chunks = [];
    for await (const chunk of textStream({ ...configOf(name), messages: [userMessage("hi")] })) {
      chunks.push(chunk);
    }
    expect(chunks).toMatchObject([
      { type: "text", text: REFUSAL },
      { type: "done", result: { output: REFUSAL, stopReason: "content_filter" } },
    ]);
  });
});

it("google: a filter that left no text fails a strict call, as an empty reply does", async () => {
  const body = { candidates: [{ finishReason: "RECITATION", content: { parts: [] } }] };
  vi.stubGlobal("fetch", jsonFetch(() => ({ body })).fetch);
  const result = textSync({
    ...configOf("google"),
    messages: [userMessage("hi")],
    responseFormat: z.object({ a: z.string() }),
    responseFormatOptions: { strict: true },
  });
  await expect(result).rejects.toThrow("Output did not match expected format");
});

describe("strict replies", () => {
  const reply = (content: string) => ({
    body: {
      choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  });
  const ask = async (replies: string[], numRetries?: number) => {
    const { fetch, requests } = jsonFetch((number) => reply(replies[number - 1]));
    vi.stubGlobal("fetch", fetch);
    const result = textSync({
      ...configOf("openai"),
      messages: [userMessage("hi")],
      responseFormat: z.object({ a: z.string() }),
      responseFormatOptions: { strict: true, ...(numRetries !== undefined && { numRetries }) },
    });
    return { result, requests };
  };
  const BAD = '{"a":1}';
  const GOOD = '{"a":"x"}';

  it("checks the reply to the last retry", async () => {
    const { result } = await ask([BAD, BAD, GOOD], 2);
    expect(await result).toMatchObject({ success: true, value: { output: { a: "x" } } });
  });

  it("counts what every try used", async () => {
    const { result } = await ask([BAD, GOOD]);
    const resolved = await result;
    expect(resolved).toMatchObject({ success: true, value: { usage: { inputTokens: 20, outputTokens: 10 } } });
    const once = await (await ask([GOOD])).result;
    if (!resolved.success || !once.success) throw new Error("unreachable");
    expect(resolved.value.cost!.totalCost).toBeCloseTo(2 * once.value.cost!.totalCost, 6);
  });

  it("does not retry with numRetries: 0", async () => {
    const { result, requests } = await ask([BAD, GOOD], 0);
    await expect(result).rejects.toThrow("after 1 attempt");
    expect(requests).toHaveLength(1);
  });
});

// What each client puts in a request, checked on the bytes it sends.

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { textSync } from "../functions.js";
import { ToolCall } from "../classes/ToolCall.js";
import {
  assistantMessage,
  messageFromJSON,
  systemMessage,
  toolMessage,
  userMessage,
} from "../classes/message/index.js";
import type { SmolConfig } from "../types.js";
import { WIRES, jsonFetch } from "./wireFakes.js";

afterEach(() => vi.unstubAllGlobals());

/** A reply each client can read, enough for a request to finish. */
const REPLIES: Record<string, unknown> = {
  openai: { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }] },
  "openai-responses": { status: "completed", output: [] },
  anthropic: { stop_reason: "end_turn", content: [], usage: { input_tokens: 1, output_tokens: 1 } },
  google: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "ok" }] } }] },
  ollama: { message: { role: "assistant", content: "ok" }, done: true },
};

async function sent(
  name: string,
  config: Partial<SmolConfig>,
): Promise<{ body: any; headers: Headers }> {
  const { fetch, requests } = jsonFetch(() => ({ body: REPLIES[name] }));
  let headers = new Headers();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    headers = new Headers(init.headers);
    return fetch(url, init);
  });
  const wire = WIRES.find((one) => one.name === name)!;
  await textSync({ ...wire.config, messages: [userMessage("hi")], ...config } as SmolConfig);
  return { body: requests[0], headers };
}

const tools = [{ name: "read", schema: z.object({ path: z.string() }) }];
const names = WIRES.map((wire) => wire.name);

describe("temperature", () => {
  const at: Record<string, { model: string; read: (body: any) => unknown }> = {
    openai: { model: "gpt-4o-mini", read: (body) => body.temperature },
    "openai-responses": { model: "gpt-4o-mini", read: (body) => body.temperature },
    anthropic: { model: "claude-haiku-4-5", read: (body) => body.temperature },
    google: { model: "gemini-2.5-flash", read: (body) => body.generationConfig.temperature },
    ollama: { model: "qwen3", read: (body) => body.options.temperature },
  };

  it.each(names)("%s sends it", async (name) => {
    const { body } = await sent(name, { model: at[name].model, temperature: 0.2 });
    expect(at[name].read(body)).toBe(0.2);
  });

  it("is left out for a model that refuses it", async () => {
    const { body } = await sent("openai", { model: "gpt-5.2", temperature: 0.2 });
    expect(body).not.toHaveProperty("temperature");
  });
});

describe("the chat request", () => {
  it("has no empty lists, which OpenAI refuses", async () => {
    const { body } = await sent("openai", {
      tools: [],
      parallelToolCalls: false,
      messages: [userMessage("a"), assistantMessage("b", { toolCalls: [] }), userMessage("c")],
    });
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("parallel_tool_calls");
    expect(body.messages[1]).not.toHaveProperty("tool_calls");
  });

  it("says whether calls may run in parallel when it has tools", async () => {
    const { body } = await sent("openai", { tools, parallelToolCalls: false });
    expect(body.parallel_tool_calls).toBe(false);
  });
});

describe("system messages on the Responses API", () => {
  const messages = [
    systemMessage("Facts."),
    systemMessage("Main prompt."),
    userMessage("one"),
    assistantMessage("two"),
    systemMessage("Job 7 is running."),
    userMessage("three"),
  ];
  const texts = (body: any) => body.input.map((item: any) => item.content);

  it("go in input, in their place", async () => {
    const { body } = await sent("openai-responses", { model: "gpt-5.6-sol", messages });
    expect(texts(body)).toEqual(["Facts.", "Main prompt.", "one", "two", "Job 7 is running.", "three"]);
    expect(body.input[0].role).toBe("developer");
    expect(body).not.toHaveProperty("instructions");
  });

  it.each(["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra"])(
    "%s reads instructions last, so a later one goes there",
    async (model) => {
      const { body } = await sent("openai-responses", { model, messages });
      expect(texts(body)).toEqual(["Facts.", "Main prompt.", "one", "two", "three"]);
      expect(body.instructions).toBe("Job 7 is running.");
    },
  );
});

describe("rawAttributes", () => {
  it.each([
    ["openai", { model: "x", messages: [], tools: [], max_completion_tokens: 9, n: 5 }],
    ["openai-responses", { model: "x", input: [], instructions: "x", max_output_tokens: 9 }],
    ["anthropic", { model: "x", messages: [], system: "x", max_tokens: 9 }],
    ["google", { contents: [] }],
    ["ollama", { model: "x", messages: [] }],
  ])("%s: cannot replace what smoltalk builds", async (name, rawAttributes) => {
    const config = { maxTokens: 100, messages: [userMessage("hi")] };
    const plain = await sent(name, config);
    const { body } = await sent(name, { ...config, rawAttributes: { ...rawAttributes } });
    expect(body).toEqual(plain.body);
  });

  it.each(["openai", "openai-responses", "anthropic", "ollama"])("%s: passes another field", async (name) => {
    const { body } = await sent(name, { rawAttributes: { top_k: 5, tool_choice: "none" } });
    expect(body).toMatchObject({ top_k: 5, tool_choice: "none" });
  });

  it("openrouter: cannot pick another model or route", async () => {
    const { fetch, requests } = jsonFetch(() => ({ body: REPLIES.openai }));
    vi.stubGlobal("fetch", fetch);
    await textSync({
      provider: "openrouter",
      model: "z-ai/glm-5",
      apiKey: { openRouter: "k" },
      messages: [userMessage("hi")],
      rawAttributes: { models: ["a"], route: "fallback", transforms: ["x"] },
    });
    expect(requests[0]).not.toHaveProperty("models");
    expect(requests[0]).not.toHaveProperty("route");
    expect(requests[0].transforms).toEqual(["x"]);
  });

  it("google: adds to config, and the client's settings win", async () => {
    const { body } = await sent("google", {
      maxTokens: 100,
      rawAttributes: { config: { topK: 5, maxOutputTokens: 9 } },
    });
    expect(body.generationConfig).toMatchObject({ topK: 5, maxOutputTokens: 100 });
  });

  it("ollama: adds to options", async () => {
    const { body } = await sent("ollama", { maxTokens: 100, rawAttributes: { options: { top_k: 5 } } });
    expect(body.options).toEqual({ top_k: 5, num_predict: 100 });
  });

  it("openai-responses: adds to text and include", async () => {
    const { body } = await sent("openai-responses", {
      responseFormat: z.object({ a: z.string() }),
      rawAttributes: { text: { verbosity: "low" }, include: ["file_search_call.results"] },
    });
    expect(body.text.verbosity).toBe("low");
    expect(body.text.format.type).toBe("json_schema");
    expect(body.include).toEqual(["reasoning.encrypted_content", "file_search_call.results"]);
  });
});

describe("reasoningEffort", () => {
  it("is sent as given to a model that has the level", async () => {
    const { body } = await sent("openai-responses", { reasoningEffort: "max" });
    expect(body.reasoning.effort).toBe("max");
  });

  it("becomes the nearest level the model has", async () => {
    const { body } = await sent("google", { reasoningEffort: "max" });
    expect(body.generationConfig.thinkingConfig.thinkingLevel).toBe("XHIGH");
  });

  it.each([
    ["openai", "gpt-5.2", (body: any) => body.reasoning_effort, "none"],
    ["anthropic", "claude-haiku-5-5", (body: any) => body.thinking, { type: "disabled" }],
    ["anthropic", "claude-haiku-4-5", (body: any) => body.thinking, undefined],
    ["google", "gemini-2.5-flash", (body: any) => body.generationConfig.thinkingConfig, { thinkingBudget: 0 }],
    ["anthropic", "claude-opus-5-5", (body: any) => body.output_config, { effort: "low" }],
    ["google", "gemini-4-hydrogen", (body: any) => body.generationConfig.thinkingConfig, { thinkingLevel: "LOW" }],
  ])("%s %s: none turns reasoning off, or as low as it goes", async (name, model, read, expected) => {
    const { body } = await sent(name, { model, reasoningEffort: "none" });
    expect(read(body)).toEqual(expected);
  });

  it("is at most high for a model the registry does not know", async () => {
    const { body } = await sent("openai", { model: "some-new-model", reasoningEffort: "max" });
    expect(body.reasoning_effort).toBe("high");
  });
});

describe("toolChoice", () => {
  const forms: Record<string, { model?: string; read: (body: any) => unknown; required: unknown; named: unknown }> = {
    openai: {
      read: (body) => body.tool_choice,
      required: "required",
      named: { type: "function", function: { name: "read" } },
    },
    "openai-responses": {
      read: (body) => body.tool_choice,
      required: "required",
      named: { type: "function", name: "read" },
    },
    anthropic: {
      model: "claude-haiku-5-5",
      read: (body) => body.tool_choice,
      required: { type: "any" },
      named: { type: "tool", name: "read" },
    },
    google: {
      read: (body) => body.toolConfig.functionCallingConfig,
      required: { mode: "ANY" },
      named: { mode: "ANY", allowedFunctionNames: ["read"] },
    },
  };

  it.each(Object.keys(forms))("%s gets it in its own form", async (name) => {
    const { model, read, required, named } = forms[name];
    const config = { tools, ...(model && { model }) };
    expect(read((await sent(name, { ...config, toolChoice: "required" })).body)).toEqual(required);
    expect(read((await sent(name, { ...config, toolChoice: { tool: "read" } })).body)).toEqual(named);
  });

  it("ollama leaves the tools out for none", async () => {
    expect((await sent("ollama", { tools, toolChoice: "none" })).body).not.toHaveProperty("tools");
  });

  const ask = (config: Partial<SmolConfig>) =>
    textSync({
      ...WIRES.find((wire) => wire.name === "anthropic")!.config,
      messages: [userMessage("hi")],
      tools,
      ...config,
    } as SmolConfig);

  it.each([
    ["a model that refuses a forced call", { toolChoice: "required" }, "cannot be made to call a tool"],
    ["a tool the call does not have", { toolChoice: { tool: "write" } }, "not one of the call's tools"],
    ["no tools at all", { tools: [], toolChoice: "required" }, "has no tools"],
    [
      "an older model that is thinking",
      { model: "claude-haiku-4-5", reasoningEffort: "high", toolChoice: "required" },
      "while it thinks",
    ],
  ] as const)("fails before sending for %s", async (_what, config, error) => {
    const { fetch, requests } = jsonFetch(() => ({ body: REPLIES.anthropic }));
    vi.stubGlobal("fetch", fetch);
    const result = await ask(config as Partial<SmolConfig>);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(error) });
    expect(requests).toHaveLength(0);
  });

  it("stops forcing a call when the tool loops, and keeps none", async () => {
    const called = toolMessage("x", { tool_call_id: "c", name: "read" });
    const config: Partial<SmolConfig> = {
      tools: [...tools, { name: "other", schema: z.object({}) }],
      messages: [userMessage("hi"), assistantMessage("", { toolCalls: [new ToolCall("c", "read", {})] }), called],
      toolLoopDetection: { enabled: true, maxCalls: 1 },
    };
    expect((await sent("openai", { ...config, toolChoice: { tool: "read" } })).body).not.toHaveProperty("tool_choice");
    expect((await sent("openai", { ...config, toolChoice: "none" })).body.tool_choice).toBe("none");
  });
});

describe("a tool that failed", () => {
  const messages = [
    userMessage("hi"),
    assistantMessage("", { toolCalls: [new ToolCall("c", "read", {})] }),
    toolMessage("No such file.", { tool_call_id: "c", name: "read", isError: true }),
  ];

  it("is marked for Anthropic and Gemini", async () => {
    const anthropic = (await sent("anthropic", { messages })).body.messages[2].content[0];
    expect(anthropic).toMatchObject({ content: "No such file.", is_error: true });
    const google = (await sent("google", { messages })).body.contents[2].parts[0].functionResponse;
    expect(google.response).toEqual({ error: "No such file." });
  });

  it("keeps the mark when saved, and adds nothing without one", () => {
    const saved = JSON.parse(JSON.stringify(messages[2]));
    expect(messageFromJSON(saved)).toMatchObject({ isError: true });
    expect(toolMessage("ok", { tool_call_id: "c", name: "read" }).toJSON()).not.toHaveProperty("isError");
  });
});

describe("maxRetries", () => {
  it.each([
    ["openai", 0, 1],
    ["openai-responses", 1, 2],
    ["anthropic", 1, 2],
    ["google", 1, 2],
  ])("%s with %i sends %i in all", async (name, maxRetries, expected) => {
    let count = 0;
    vi.stubGlobal("fetch", async () => {
      count += 1;
      const headers = { "content-type": "application/json", "retry-after-ms": "1" };
      return new Response(JSON.stringify({ error: { code: 503, message: "Busy." } }), { status: 503, headers });
    });
    const wire = WIRES.find((one) => one.name === name)!;
    await expect(textSync({ ...wire.config, messages: [userMessage("hi")], maxRetries })).rejects.toThrow();
    expect(count).toBe(expected);
  });
});

describe("headers", () => {
  it.each(names)("%s sends the caller's, but not a credential", async (name) => {
    const extra = { "x-gateway": "g", Authorization: "Bearer stolen", "X-Api-Key": "stolen", "x-goog-api-key": "stolen" };
    const { headers } = await sent(name, { headers: extra });
    expect(headers.get("x-gateway")).toBe("g");
    expect([...headers.values()].join(" ")).not.toContain("stolen");
  });

  it("anthropic keeps its API version", async () => {
    const { headers } = await sent("anthropic", { headers: { "anthropic-version": "2099-01-01" } });
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
  });
});

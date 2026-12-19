import { describe, it, expect } from "vitest";
import { z } from "zod";
import { SmolGoogle } from "./google.js";
import { ToolCall } from "../classes/ToolCall.js";
import { AssistantMessage, toolMessage, userMessage } from "../classes/message/index.js";

function makeClient() {
  return new SmolGoogle({
    model: "gemini-3-pro-preview",
    apiKey: { google: "test-key" },
    messages: [],
  } as any);
}

describe("Google: includeServerSideToolInvocations (error 1)", () => {
  it("sets it when function tools + web_search are combined", () => {
    const client = makeClient();
    const req = (client as any).buildRequest({
      model: "gemini-3-pro-preview",
      messages: [],
      tools: [{ name: "foo", description: "d", schema: z.object({ x: z.string() }) }],
      hostedTools: ["web_search"],
    });
    expect(req.config.toolConfig?.includeServerSideToolInvocations).toBe(true);
  });

  it("does not set it when only function tools are present", () => {
    const client = makeClient();
    const req = (client as any).buildRequest({
      model: "gemini-3-pro-preview",
      messages: [],
      tools: [{ name: "foo", description: "d", schema: z.object({ x: z.string() }) }],
    });
    expect(req.config.toolConfig?.includeServerSideToolInvocations).toBeUndefined();
  });

  it("does not set it when only web_search is present", () => {
    const client = makeClient();
    const req = (client as any).buildRequest({
      model: "gemini-3-pro-preview",
      messages: [],
      hostedTools: ["web_search"],
    });
    expect(req.config.toolConfig?.includeServerSideToolInvocations).toBeUndefined();
  });
});

describe("Google: thought_signature round-trip on functionCall parts (error 2)", () => {
  it("captures thoughtSignature riding on a functionCall part", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        generateContent: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: { name: "researchAgent", args: { q: "hi" } },
                    thoughtSignature: "SIG123",
                  },
                ],
              },
            },
          ],
          usageMetadata: {},
        }),
      },
    };
    const res = await (client as any).__textSync({
      model: "gemini-3-pro-preview",
      contents: [],
      config: {},
    });
    expect(res.success).toBe(true);
    expect(res.value.toolCalls).toHaveLength(1);
    expect(res.value.toolCalls[0].thoughtSignature).toBe("SIG123");
  });

  it("treats an answer part carrying a thoughtSignature as output, not thinking", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        // Gemini 3 rides a thoughtSignature on the final ANSWER part (no
        // `thought: true`). The text must surface as output, not thinking.
        generateContent: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: "The answer is 42.", thoughtSignature: "ANSWER_SIG" }],
              },
            },
          ],
          usageMetadata: {},
        }),
      },
    };
    const res = await (client as any).__textSync({
      model: "gemini-3-pro-preview",
      contents: [],
      config: {},
    });
    expect(res.success).toBe(true);
    expect(res.value.output).toBe("The answer is 42.");
    expect(res.value.thinkingBlocks ?? []).toHaveLength(0);
  });

  it("captures a genuine thought part (thought: true) as a thinking block", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        generateContent: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  { text: "Let me reason.", thought: true, thoughtSignature: "THINK_SIG" },
                  { text: "Final answer.", thoughtSignature: "ANSWER_SIG" },
                ],
              },
            },
          ],
          usageMetadata: {},
        }),
      },
    };
    const res = await (client as any).__textSync({
      model: "gemini-3-pro-preview",
      contents: [],
      config: {},
    });
    expect(res.success).toBe(true);
    expect(res.value.output).toBe("Final answer.");
    expect(res.value.thinkingBlocks).toHaveLength(1);
    expect(res.value.thinkingBlocks[0].text).toBe("Let me reason.");
    expect(res.value.thinkingBlocks[0].signature).toBe("THINK_SIG");
    expect(res.value.thinkingBlocks[0].provider).toBe("google");
  });

  it("ToolCall.toGoogle() re-emits the thoughtSignature on the part", () => {
    const tc = new ToolCall("", "foo", { x: 1 }, { thoughtSignature: "SIG" });
    expect(tc.toGoogle()).toEqual({
      functionCall: { name: "foo", args: { x: 1 } },
      thoughtSignature: "SIG",
    });
  });

  it("ToolCall.toGoogle() omits thoughtSignature when absent", () => {
    const tc = new ToolCall("", "foo", { x: 1 });
    expect(tc.toGoogle()).toEqual({ functionCall: { name: "foo", args: { x: 1 } } });
  });

  it("ToolCall round-trips thoughtSignature through JSON", () => {
    const tc = new ToolCall("", "foo", { x: 1 }, { thoughtSignature: "SIG" });
    const back = ToolCall.fromJSON(tc.toJSON());
    expect(back.thoughtSignature).toBe("SIG");
  });

  it("AssistantMessage.toGoogleMessage puts the signature on the functionCall part", () => {
    const msg = new AssistantMessage(null, {
      toolCalls: [new ToolCall("", "foo", { x: 1 }, { thoughtSignature: "SIG" })],
    });
    const g = msg.toGoogleMessage();
    const fcPart: any = (g.parts || []).find((p: any) => p.functionCall);
    expect(fcPart.thoughtSignature).toBe("SIG");
  });
});

// Wraps a fixed list of chunks as the async-iterable that
// generateContentStream resolves to.
function streamOf(chunks: any[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
      yield { candidates: [{ finishReason: "STOP" }] };
    },
  };
}

async function collect(gen: AsyncGenerator<any>): Promise<any[]> {
  const out: any[] = [];
  for await (const c of gen) out.push(c);
  return out;
}

describe("Google: thought_signature on the streaming path (error 2)", () => {
  it("captures thoughtSignature on a functionCall part without misfiling it as thinking", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        generateContentStream: async () =>
          streamOf([
            {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: { name: "researchAgent", args: { q: "hi" } },
                        thoughtSignature: "SIG123",
                      },
                    ],
                  },
                },
              ],
            },
          ]),
      },
    };
    const chunks = await collect(
      (client as any)._textStream({ model: "gemini-3-pro-preview", messages: [] }),
    );
    // The part carries both functionCall and thoughtSignature; it must surface
    // as a tool call (with the signature), not a thinking block.
    expect(chunks.some((c) => c.type === "thinking")).toBe(false);
    const toolCallChunk = chunks.find((c) => c.type === "tool_call");
    expect(toolCallChunk).toBeDefined();
    expect(toolCallChunk.toolCall.name).toBe("researchAgent");
    expect(toolCallChunk.toolCall.thoughtSignature).toBe("SIG123");
    const done = chunks.find((c) => c.type === "done");
    expect(done.result.toolCalls[0].thoughtSignature).toBe("SIG123");
  });

  it("treats an answer part carrying a thoughtSignature as text, not thinking", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        // Gemini 3 rides a thoughtSignature on the final ANSWER part (no
        // `thought: true`). It must stream as text, not as a thinking block.
        generateContentStream: async () =>
          streamOf([
            {
              candidates: [
                {
                  content: {
                    parts: [{ text: "The answer is 42.", thoughtSignature: "ANSWER_SIG" }],
                  },
                },
              ],
            },
          ]),
      },
    };
    const chunks = await collect(
      (client as any)._textStream({ model: "gemini-3-pro-preview", messages: [] }),
    );
    expect(chunks.some((c) => c.type === "thinking")).toBe(false);
    const textChunk = chunks.find((c) => c.type === "text");
    expect(textChunk?.text).toBe("The answer is 42.");
    const done = chunks.find((c) => c.type === "done");
    expect(done.result.output).toBe("The answer is 42.");
    expect(done.result.thinkingBlocks ?? []).toHaveLength(0);
  });

  it("captures a genuine thought part (thought: true) as a thinking block", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        generateContentStream: async () =>
          streamOf([
            {
              candidates: [
                {
                  content: {
                    parts: [
                      { text: "Let me reason.", thought: true, thoughtSignature: "THINK_SIG" },
                      { text: "Final answer.", thoughtSignature: "ANSWER_SIG" },
                    ],
                  },
                },
              ],
            },
          ]),
      },
    };
    const chunks = await collect(
      (client as any)._textStream({ model: "gemini-3-pro-preview", messages: [] }),
    );
    const thinking = chunks.find((c) => c.type === "thinking");
    expect(thinking?.text).toBe("Let me reason.");
    expect(thinking?.signature).toBe("THINK_SIG");
    const done = chunks.find((c) => c.type === "done");
    expect(done.result.output).toBe("Final answer.");
    expect(done.result.thinkingBlocks).toHaveLength(1);
  });

  it("backfills a thoughtSignature that arrives in a later chunk than the functionCall", async () => {
    const client = makeClient();
    (client as any).client = {
      models: {
        generateContentStream: async () =>
          streamOf([
            {
              candidates: [
                { content: { parts: [{ functionCall: { name: "foo", args: { x: 1 } } }] } },
              ],
            },
            {
              candidates: [
                {
                  content: {
                    parts: [{ functionCall: { name: "foo" }, thoughtSignature: "LATE" }],
                  },
                },
              ],
            },
          ]),
      },
    };
    const chunks = await collect(
      (client as any)._textStream({ model: "gemini-3-pro-preview", messages: [] }),
    );
    const toolCalls = chunks.filter((c) => c.type === "tool_call");
    // Deduped to a single call whose signature was backfilled from chunk 2.
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0].toolCall.name).toBe("foo");
    expect(toolCalls[0].toolCall.arguments).toEqual({ x: 1 });
    expect(toolCalls[0].toolCall.thoughtSignature).toBe("LATE");
  });

  it("reads a second part with arguments as a second call", async () => {
    const call = (x: number) => ({ functionCall: { name: "foo", args: { x } } });
    const client = makeClient();
    (client as any).client = {
      models: {
        generateContentStream: async () =>
          streamOf([
            { candidates: [{ content: { parts: [call(1), call(2)] } }] },
            { candidates: [{ content: { parts: [{ functionCall: { name: "foo" }, thoughtSignature: "LATE" }] } }] },
          ]),
      },
    };
    const chunks = await collect(
      (client as any)._textStream({ model: "gemini-3-pro-preview", messages: [] }),
    );
    const toolCalls = chunks.filter((c) => c.type === "tool_call").map((c) => c.toolCall.toJSON());
    // No id is made up from the name: the two calls would share it.
    expect(toolCalls).toEqual([
      { id: "", name: "foo", arguments: { x: 1 } },
      { id: "", name: "foo", arguments: { x: 2 }, thoughtSignature: "LATE" },
    ]);
  });

  it("keeps two calls that take no arguments", async () => {
    const client = makeClient();
    const now = { functionCall: { name: "now" } };
    (client as any).client = {
      models: {
        generateContentStream: async () =>
          streamOf([{ candidates: [{ content: { parts: [{ ...now, thoughtSignature: "S" }, now] } }] }]),
      },
    };
    const chunks = await collect(
      (client as any)._textStream({ model: "gemini-3-pro-preview", messages: [] }),
    );
    expect(chunks.filter((c) => c.type === "tool_call")).toHaveLength(2);
  });
});

describe("Google: thinking blocks and their provider", () => {
  const google = { provider: "google", model: "gemini-3-pro-preview", replayRecords: true };
  const thoughtsIn = (content: any) => content.parts.filter((part: any) => part.thought);

  it("an Anthropic thinking block is not sent to Google", () => {
    const message = new AssistantMessage("x", {
      thinkingBlocks: [{ text: "a", signature: "s", provider: "anthropic" }],
    });
    expect(thoughtsIn(message.toGoogleMessage(google))).toEqual([]);
  });

  it("an untagged thinking block is still sent to Google", () => {
    const message = new AssistantMessage("x", { thinkingBlocks: [{ text: "old", signature: "s" }] });
    expect(thoughtsIn(message.toGoogleMessage(google))).toHaveLength(1);
  });
});

describe("Google: a function call with no thought signature", () => {
  const PLACEHOLDER = "skip_thought_signature_validator";
  const callParts = (content: any) => content.parts.filter((part: any) => part.functionCall);
  const weatherCall = (city: string, thoughtSignature?: string) =>
    new ToolCall("", "getWeather", { city }, { thoughtSignature });

  it("gives the first call the placeholder and leaves the second alone", () => {
    const message = new AssistantMessage("Checking both.", {
      toolCalls: [weatherCall("Paris"), weatherCall("Rome")],
    });
    const [first, second] = callParts(message.toGoogleMessage());
    expect(first.thoughtSignature).toBe(PLACEHOLDER);
    expect(second).not.toHaveProperty("thoughtSignature");
  });

  it("keeps a real signature on the first call", () => {
    const message = new AssistantMessage(null, {
      toolCalls: [weatherCall("Paris", "SIG"), weatherCall("Rome")],
    });
    const [first, second] = callParts(message.toGoogleMessage());
    expect(first.thoughtSignature).toBe("SIG");
    expect(second).not.toHaveProperty("thoughtSignature");
  });

  it("keeps a real signature on a later call", () => {
    const message = new AssistantMessage(null, {
      toolCalls: [weatherCall("Paris"), weatherCall("Rome", "SIG")],
    });
    const [first, second] = callParts(message.toGoogleMessage());
    expect(first.thoughtSignature).toBe(PLACEHOLDER);
    expect(second.thoughtSignature).toBe("SIG");
  });

  it("leaves a thought part's own signature alone", () => {
    const message = new AssistantMessage(null, {
      thinkingBlocks: [{ text: "thinking", signature: "THOUGHT_SIG", provider: "google" }],
      toolCalls: [weatherCall("Paris")],
    });
    const content: any = message.toGoogleMessage();
    expect(content.parts[0]).toMatchObject({ thought: true, thoughtSignature: "THOUGHT_SIG" });
    expect(callParts(content)[0].thoughtSignature).toBe(PLACEHOLDER);
  });

  it("treats an empty signature as missing", () => {
    const message = new AssistantMessage(null, {
      toolCalls: [weatherCall("Paris", ""), weatherCall("Rome", "")],
    });
    const [first, second] = callParts(message.toGoogleMessage());
    expect(first.thoughtSignature).toBe(PLACEHOLDER);
    expect(second).not.toHaveProperty("thoughtSignature");
  });

  it("adds no signature to a message without tool calls", () => {
    const textOnly: any = new AssistantMessage("hello").toGoogleMessage();
    const empty: any = new AssistantMessage(null).toGoogleMessage();
    for (const part of textOnly.parts) {
      expect(part).not.toHaveProperty("thoughtSignature");
    }
    expect(empty.parts).toEqual([]);
  });

  it("never stores the placeholder on the message", () => {
    const message = new AssistantMessage(null, {
      toolCalls: [weatherCall("Paris"), weatherCall("Rome")],
    });
    const before = message.toJSON();
    message.toGoogleMessage();
    expect(message.toolCalls?.map((call) => call.thoughtSignature)).toEqual([undefined, undefined]);
    expect(message.toJSON()).toEqual(before);
  });

  it("puts the placeholder in the request the client builds", () => {
    const req = (makeClient() as any).buildRequest({
      model: "gemini-3-pro-preview",
      messages: [
        userMessage("What's the weather in Paris?"),
        new AssistantMessage(null, { toolCalls: [weatherCall("Paris")] }),
        toolMessage("18C, sunny", { tool_call_id: "", name: "getWeather" }),
      ],
    });
    expect(callParts(req.contents[1])[0].thoughtSignature).toBe(PLACEHOLDER);
  });
});

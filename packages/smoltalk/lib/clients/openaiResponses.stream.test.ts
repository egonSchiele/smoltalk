import { describe, it, expect } from "vitest";
import OpenAI from "openai";
import { SmolOpenAiResponses } from "./openaiResponses.js";
import { SmolError, SmolQuotaError } from "../smolError.js";
import { userMessage } from "../classes/message/index.js";
import type { SmolConfig } from "../types.js";

// Feeds canned stream events into the real _textStream and collects the
// tool calls it yields.
async function toolCallsFromStream(events: any[]) {
  const provider = new SmolOpenAiResponses({
    model: "gpt-4o",
    provider: "openai-responses",
    messages: [],
    apiKey: { openAi: "k" },
  });
  (provider as any).client.responses.create = async () => {
    async function* gen() {
      for (const event of events) {
        yield event;
      }
    }
    return gen();
  };
  const toolCalls = [];
  for await (const chunk of provider._textStream({
    model: "gpt-4o",
    provider: "openai-responses",
    messages: [userMessage("hi")],
  } as SmolConfig)) {
    if (chunk.type === "tool_call") {
      toolCalls.push(chunk.toolCall);
    }
  }
  return toolCalls;
}

const addedItem = {
  type: "response.output_item.added",
  output_index: 0,
  item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "add", arguments: "" },
};
const argumentEvents = [
  { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"a":1,' },
  { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '"b":2}' },
  // As in openai 7.x, this event has no name.
  { type: "response.function_call_arguments.done", item_id: "fc_1", arguments: '{"a":1,"b":2}' },
];
const doneItem = {
  type: "response.output_item.done",
  output_index: 0,
  item: {
    type: "function_call",
    id: "fc_1",
    call_id: "call_1",
    name: "add",
    arguments: '{"a":1,"b":2}',
  },
};
const completed = {
  type: "response.completed",
  response: { status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1 } },
};

describe("SmolOpenAiResponses streamed function calls", () => {
  it("takes the name and call_id from the output item events", async () => {
    const toolCalls = await toolCallsFromStream([addedItem, ...argumentEvents, doneItem, completed]);

    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0].name).toBe("add");
    expect(toolCalls[0].id).toBe("call_1");
    expect(toolCalls[0].arguments).toEqual({ a: 1, b: 2 });
  });

  it("keeps the name when the stream ends before output_item.done", async () => {
    const incomplete = {
      type: "response.incomplete",
      response: {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    };
    const toolCalls = await toolCallsFromStream([addedItem, ...argumentEvents, incomplete]);

    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0].name).toBe("add");
    expect(toolCalls[0].id).toBe("call_1");
  });

  it("still builds the call from output_item.done alone", async () => {
    const toolCalls = await toolCallsFromStream([doneItem, completed]);

    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0].name).toBe("add");
    expect(toolCalls[0].arguments).toEqual({ a: 1, b: 2 });
  });
});

describe("SmolOpenAiResponses streamed hosted tools", () => {
  it("reports a web search from the finished response, priced as on the sync path", async () => {
    const provider = new SmolOpenAiResponses({
      model: "gpt-4o",
      provider: "openai-responses",
      messages: [],
      apiKey: { openAi: "k" },
    });
    (provider as any).client.responses.create = async () => {
      async function* gen() {
        yield {
          type: "response.completed",
          response: {
            status: "completed",
            output: [{ type: "web_search_call", action: { query: "weather" } }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        };
      }
      return gen();
    };
    let result: any;
    for await (const chunk of provider._textStream({
      model: "gpt-4o",
      provider: "openai-responses",
      messages: [userMessage("hi")],
    } as SmolConfig)) {
      if (chunk.type === "done") {
        result = chunk.result;
      }
    }

    expect(result.hostedToolResults?.[0]).toMatchObject({
      tool: "web_search",
      provider: "openai-responses",
      callCount: 1,
    });
    expect(result.cost?.hostedToolsCost).toBe(0.01);
  });
});

describe("SmolOpenAiResponses stream failures", () => {
  it("raises an error for response.failed, even after text and a tool call", async () => {
    const failed = {
      type: "response.failed",
      response: {
        status: "failed",
        output: [],
        error: { code: "server_error", message: "Something went wrong." },
      },
    };
    const error = await toolCallsFromStream([
      { type: "response.output_text.delta", delta: "Partial" },
      addedItem,
      ...argumentEvents,
      failed,
    ]).catch((err) => err);

    expect(error).toBeInstanceOf(SmolError);
    expect(error.message).toBe("Something went wrong.");
    expect(error.code).toBe("server_error");
  });

  it("raises an error when the stream ends with no completed or incomplete event", async () => {
    const error = await toolCallsFromStream([addedItem, ...argumentEvents, doneItem]).catch(
      (err) => err,
    );

    expect(error).toBeInstanceOf(SmolError);
    expect(error.message).toMatch(/stream ended before the response finished/);
  });

  it("maps an API error raised while the stream is read", async () => {
    const provider = new SmolOpenAiResponses({
      model: "gpt-4o",
      provider: "openai-responses",
      messages: [],
      apiKey: { openAi: "k" },
    });
    (provider as any).client.responses.create = async () => {
      async function* gen(): AsyncGenerator<never> {
        throw new OpenAI.RateLimitError(
          429,
          { code: "insufficient_quota", message: "You exceeded your current quota." },
          undefined,
          new Headers(),
        );
      }
      return gen();
    };
    let error: any;
    try {
      for await (const _chunk of provider._textStream({
        model: "gpt-4o",
        provider: "openai-responses",
        messages: [userMessage("hi")],
      } as SmolConfig)) {
        // Nothing arrives before the error.
      }
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(SmolQuotaError);
    expect(error.status).toBe(429);
    expect(error.code).toBe("insufficient_quota");
  });
});

/** Server-sent events, as OpenAI streams a response. `after` runs once they
 *  are queued, with the request's signal, and may keep the stream open. */
function sse(
  events: any[],
  after?: (controller: ReadableStreamDefaultController, signal?: AbortSignal) => void,
): typeof fetch {
  return (async (_url: any, init: any) => {
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(
            encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
          );
        }
        if (after) {
          after(controller, init?.signal);
        } else {
          controller.close();
        }
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }) as typeof fetch;
}

/** A client whose real SDK talks to `fetch`. */
function providerWithFetch(fetch: typeof globalThis.fetch): SmolOpenAiResponses {
  const provider = new SmolOpenAiResponses({
    model: "gpt-4o",
    provider: "openai-responses",
    messages: [],
    apiKey: { openAi: "k" },
  });
  (provider as any).client = new OpenAI({ apiKey: "k", fetch, maxRetries: 0 });
  return provider;
}

// These run the real SDK, because the behaviour under test is the SDK's.
describe("SmolOpenAiResponses raw stream", () => {
  const created = {
    type: "response.created",
    sequence_number: 0,
    response: { status: "in_progress", output: [] },
  };
  const textDelta = {
    type: "response.output_text.delta",
    delta: "Hello",
    sequence_number: 2,
    item_id: "msg_1",
    output_index: 0,
    content_index: 0,
  };
  const streamConfig = {
    model: "gpt-4o",
    provider: "openai-responses",
    messages: [userMessage("hi")],
  } as SmolConfig;

  // The SDK's `responses.stream()` helper threw "Unhandled response stream
  // event: unknown" on an event like this one, which the ChatGPT plan's
  // route sends with its moderation results.
  it("skips an event type it does not know", async () => {
    const provider = providerWithFetch(
      sse([
        created,
        {
          type: "response.metadata",
          sequence_number: 1,
          response_id: "resp_1",
          metadata: { openai_chatgpt_moderation_metadata: {} },
        },
        textDelta,
        {
          type: "response.completed",
          sequence_number: 3,
          response: {
            status: "completed",
            output: [],
            usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
          },
        },
      ]),
    );
    const chunks = [];
    for await (const chunk of provider._textStream(streamConfig)) {
      chunks.push(chunk);
    }

    expect(chunks.filter((chunk) => chunk.type === "text")).toEqual([
      { type: "text", text: "Hello" },
    ]);
    expect(chunks.at(-1)?.type).toBe("done");
  });

  // The SDK's raw stream ends quietly on an abort. That must not read as a
  // dropped connection, which callers retry.
  it("reports an abort partway through the stream as an abort", async () => {
    const provider = providerWithFetch(
      sse([created, textDelta], (controller, signal) => {
        signal?.addEventListener("abort", () => {
          controller.error(new DOMException("This operation was aborted", "AbortError"));
        });
      }),
    );
    const abort = new AbortController();
    let error: any;
    try {
      for await (const chunk of provider._textStream({
        ...streamConfig,
        abortSignal: abort.signal,
      })) {
        if (chunk.type === "text") {
          abort.abort();
        }
      }
    } catch (err) {
      error = err;
    }

    expect(error.name).toBe("AbortError");
    expect(error.message).not.toMatch(/stream ended/);
  });
});

it("counts cache writes apart from the input, at the write price", async () => {
  const provider = new SmolOpenAiResponses({
    model: "gpt-6.2-sol",
    provider: "openai-responses",
    messages: [],
    apiKey: { openAi: "k" },
  });
  const { usage, cost } = (provider as any).calculateUsageAndCost({
    input_tokens: 1_000_000,
    input_tokens_details: { cached_tokens: 200_000, cache_write_tokens: 300_000 },
    output_tokens: 0,
    total_tokens: 1_000_000,
  });
  expect(usage).toMatchObject({
    inputTokens: 500_000,
    cachedInputTokens: 200_000,
    cacheCreationInputTokens: 300_000,
  });
  expect(cost.cacheCreationInputCost).toBeGreaterThan(0);
});

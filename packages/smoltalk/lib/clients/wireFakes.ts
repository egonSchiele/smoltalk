// Fake provider replies in each wire format, for tests that run the same
// case against every client. A test says what the model did ("wrote this
// text, then called this tool"), and each wire turns that into the bytes its
// provider would send. Nothing here reaches the network.

import type { SmolConfig } from "../types.js";

/** One thing the model did in a reply. A tool call's `args` is the JSON text
 *  the provider streams, which a test can cut short. */
export type ReplyStep =
  | { text: string }
  | { tool: string; args: string; id?: string };

/** How a streamed reply ends: as it should, at the token limit, with the
 *  connection closing early, with the connection breaking so that reading it
 *  throws, with the connection left open, or with an error from the provider
 *  partway through. */
export type StreamEnd = "finished" | "limit" | "dropped" | "broken" | "open" | "error";

/** What fetch throws when a connection breaks partway through a body. */
export const BROKEN_CONNECTION = "terminated";

export type Wire = {
  name: string;
  config: Pick<SmolConfig, "model" | "provider" | "apiKey" | "baseUrl">;
  /** Ollama and Gemini send a call's arguments as an object, so they have no
   *  argument text that can be malformed. */
  argumentsAreText: boolean;
  /** Whether the provider says how many tokens went to reasoning. The fake
   *  replies that do say 2. */
  countsReasoning: boolean;
  streamBody: (steps: ReplyStep[], end: StreamEnd) => string;
};

/** The error message every fake provider sends. */
export const PROVIDER_ERROR = "The provider broke.";

const data = (event: object) => `data: ${JSON.stringify(event)}\n\n`;
const named = (event: { type: string }) => `event: ${event.type}\n${data(event)}`;
const isWhole = (end: StreamEnd) => end === "finished" || end === "limit";
const ending = (end: StreamEnd, finished: string, error: string) => {
  if (isWhole(end)) return finished;
  return end === "error" ? error : "";
};

function chatBody(steps: ReplyStep[], end: StreamEnd): string {
  const chunk = (delta: object, finish_reason: string | null = null) =>
    data({ id: "x", choices: [{ index: 0, delta, finish_reason }] });
  let toolIndex = 0;
  const body = steps.map((step) =>
    "text" in step
      ? chunk({ content: step.text })
      : chunk({
          tool_calls: [
            { index: toolIndex++, id: step.id ?? `call_${toolIndex}`, type: "function", function: { name: step.tool, arguments: step.args } },
          ],
        }),
  );
  const usage = data({ id: "x", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 2 } } });
  const reason = steps.some((step) => "tool" in step) ? "tool_calls" : "stop";
  const finish = chunk({}, end === "limit" ? "length" : reason) + usage + "data: [DONE]\n\n";
  return body.join("") + ending(end, finish, data({ error: { message: PROVIDER_ERROR, code: "server_error" } }));
}

function responsesBody(steps: ReplyStep[], end: StreamEnd): string {
  const body = steps.map((step, output_index) => {
    if ("text" in step) {
      const item = { type: "message", id: `m${output_index}`, role: "assistant", content: [{ type: "output_text", text: step.text }] };
      return (
        named({ type: "response.output_item.added", output_index, item: { ...item, content: [] } } as any) +
        named({ type: "response.output_text.delta", output_index, content_index: 0, delta: step.text } as any) +
        (isWhole(end) ? named({ type: "response.output_item.done", output_index, item } as any) : "")
      );
    }
    const item = { type: "function_call", id: `f${output_index}`, call_id: step.id ?? `call_${output_index}`, name: step.tool, arguments: step.args };
    return (
      named({ type: "response.output_item.added", output_index, item: { ...item, arguments: "" } } as any) +
      named({ type: "response.function_call_arguments.delta", item_id: item.id, delta: step.args } as any) +
      (isWhole(end) ? named({ type: "response.output_item.done", output_index, item } as any) : "")
    );
  });
  const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15, output_tokens_details: { reasoning_tokens: 2 } };
  const ended =
    end === "limit"
      ? { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }
      : { status: "completed" };
  const finish = named({ type: `response.${ended.status}`, response: { ...ended, output: [], usage } } as any);
  return body.join("") + ending(end, finish, named({ type: "error", code: "server_error", message: PROVIDER_ERROR } as any));
}

function anthropicBody(steps: ReplyStep[], end: StreamEnd): string {
  const start = named({ type: "message_start", message: { id: "m", usage: { input_tokens: 10, output_tokens: 0 } } } as any);
  const body = steps.map((step, index) => {
    const isText = "text" in step;
    const content_block = isText
      ? { type: "text", text: "" }
      : { type: "tool_use", id: step.id ?? `call_${index}`, name: step.tool, input: {} };
    const delta = isText
      ? { type: "text_delta", text: step.text }
      : { type: "input_json_delta", partial_json: step.args };
    return (
      named({ type: "content_block_start", index, content_block } as any) +
      named({ type: "content_block_delta", index, delta } as any) +
      (isWhole(end) ? named({ type: "content_block_stop", index } as any) : "")
    );
  });
  const reason = steps.some((step) => "tool" in step) ? "tool_use" : "end_turn";
  const stop_reason = end === "limit" ? "max_tokens" : reason;
  const finish =
    named({ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 5, output_tokens_details: { thinking_tokens: 2 } } } as any) +
    named({ type: "message_stop" });
  return start + body.join("") + ending(end, finish, named({ type: "error", error: { type: "api_error", message: PROVIDER_ERROR } } as any));
}

function googleBody(steps: ReplyStep[], end: StreamEnd): string {
  const chunk = (parts: object[], extra: object = {}) => data({ candidates: [{ content: { role: "model", parts }, ...extra }] });
  const body = steps.map((step) =>
    "text" in step
      ? chunk([{ text: step.text }])
      : chunk([{ functionCall: { name: step.tool, args: JSON.parse(step.args), ...(step.id && { id: step.id }) } }]),
  );
  const finish = data({
    candidates: [{ content: { role: "model", parts: [] }, finishReason: end === "limit" ? "MAX_TOKENS" : "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 15 },
  });
  return body.join("") + ending(end, finish, data({ error: { code: 500, status: "INTERNAL", message: PROVIDER_ERROR } }));
}

function ollamaBody(steps: ReplyStep[], end: StreamEnd): string {
  const line = (event: object) => `${JSON.stringify(event)}\n`;
  const body = steps.map((step) =>
    "text" in step
      ? line({ message: { role: "assistant", content: step.text }, done: false })
      : line({
          message: { role: "assistant", content: "", tool_calls: [{ ...(step.id && { id: step.id }), function: { name: step.tool, arguments: JSON.parse(step.args) } }] },
          done: false,
        }),
  );
  const finish = line({ message: { role: "assistant", content: "" }, done: true, done_reason: end === "limit" ? "length" : "stop", prompt_eval_count: 10, eval_count: 5 });
  return body.join("") + ending(end, finish, line({ error: PROVIDER_ERROR }));
}

export const WIRES: Wire[] = [
  {
    name: "openai",
    config: { provider: "openai", model: "gpt-4o-mini", apiKey: { openAi: "k" } },
    argumentsAreText: true,
    countsReasoning: true,
    streamBody: chatBody,
  },
  {
    name: "openai-responses",
    config: { provider: "openai-responses", model: "gpt-6.2-sol", apiKey: { openAi: "k" } },
    argumentsAreText: true,
    countsReasoning: true,
    streamBody: responsesBody,
  },
  {
    name: "anthropic",
    config: { provider: "anthropic", model: "claude-opus-5-5", apiKey: { anthropic: "k" } },
    argumentsAreText: true,
    countsReasoning: true,
    streamBody: anthropicBody,
  },
  {
    name: "google",
    config: { provider: "google", model: "gemini-4-hydrogen", apiKey: { google: "k" } },
    argumentsAreText: false,
    countsReasoning: true,
    streamBody: googleBody,
  },
  {
    name: "ollama",
    config: { provider: "ollama", model: "qwen3", baseUrl: { ollama: "http://ollama.test" } },
    argumentsAreText: false,
    countsReasoning: false,
    streamBody: ollamaBody,
  },
];

/** A fetch that answers every request with one streamed body. With
 *  `end: "open"` the body stays open until the request is aborted. With
 *  `end: "broken"` reading past the body throws, as a lost connection does. */
export function streamingFetch(body: string, end: StreamEnd): typeof fetch {
  return async (_url, init) => {
    let sent = false;
    const stream = new ReadableStream({
      pull(controller) {
        if (end !== "broken") {
          return;
        }
        // An error raised with the body still queued would discard it.
        if (sent) {
          controller.error(new TypeError(BROKEN_CONNECTION));
          return;
        }
        sent = true;
        controller.enqueue(new TextEncoder().encode(body));
      },
      start(controller) {
        if (end === "broken") {
          return;
        }
        controller.enqueue(new TextEncoder().encode(body));
        if (end !== "open") {
          controller.close();
          return;
        }
        init?.signal?.addEventListener("abort", () =>
          controller.error(new DOMException("This operation was aborted", "AbortError")),
        );
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

/** A fetch that answers with JSON, and keeps each request's body. */
export function jsonFetch(
  reply: (requestNumber: number) => { status?: number; body: unknown },
): { fetch: typeof fetch; requests: any[] } {
  const requests: any[] = [];
  return {
    requests,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const { status = 200, body } = reply(requests.length);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", "x-should-retry": "false" },
      });
    },
  };
}

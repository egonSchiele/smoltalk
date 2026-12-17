import { describe, it, expect } from "vitest";
import { SmolOpenAiResponses } from "./openaiResponses.js";
import { assistantMessage, userMessage } from "../classes/message/index.js";
import { ToolCall } from "../classes/ToolCall.js";
import type { PromptResult, SmolConfig } from "../types.js";

// Encrypted reasoning from the Responses API goes back to the same model.
// See "Reasoning sent back to the model" in CLAUDE.md.
const REASONING_MODEL = "gpt-5-mini";
const PLAIN_MODEL = "gpt-4o";

const item = {
  type: "reasoning",
  id: "rs_1",
  encrypted_content: "xyz",
  summary: [{ type: "summary_text", text: "plan" }],
};
const call = { type: "function_call", id: "fc_1", call_id: "c1", name: "ls", arguments: "{}" };

function provider(model: string): SmolOpenAiResponses {
  return new SmolOpenAiResponses({
    model,
    provider: "openai-responses",
    messages: [],
    apiKey: { openAi: "k" },
  });
}

function config(model: string, extra: Partial<SmolConfig> = {}): SmolConfig {
  return { model, provider: "openai-responses", messages: [userMessage("hi")], ...extra } as SmolConfig;
}

const build = (model: string, extra: Partial<SmolConfig> = {}) =>
  (provider(model) as any).buildRequest(config(model, extra));

describe("SmolOpenAiResponses encrypted reasoning", () => {
  it("include asks for encrypted reasoning for a reasoning model", () => {
    expect(build(REASONING_MODEL).include).toEqual(["reasoning.encrypted_content"]);
  });

  it("a model that does not reason gets the same request as today", () => {
    expect(build(PLAIN_MODEL).include).toBeUndefined();
  });

  it("include keeps logprobs and adds encrypted reasoning", () => {
    const include = build(REASONING_MODEL, { logprobs: {} }).include;
    expect(include).toContain("message.output_text.logprobs");
    expect(include).toContain("reasoning.encrypted_content");
  });

  it("replayReasoning false asks for no encrypted reasoning", () => {
    expect(build(REASONING_MODEL, { replayReasoning: false }).include).toBeUndefined();
  });

  it("finds a reasoning model in per-call model data", () => {
    const modelData = {
      schemaVersion: 1,
      generatedAt: "2026-11-10T00:00:00Z",
      models: [
        {
          type: "text",
          modelName: "my-reasoner",
          provider: "openai-responses",
          maxInputTokens: 1000,
          maxOutputTokens: 1000,
          reasoning: { levels: ["low", "high"] },
        },
      ],
      hostedTools: [],
    } as any;
    expect(build("my-reasoner", { modelData }).include).toEqual(["reasoning.encrypted_content"]);
  });

  it("keeps the summary text for logs when replay is off and nothing is encrypted", async () => {
    const client = provider(REASONING_MODEL);
    const { encrypted_content: _dropped, ...plain } = item;
    (client as any).client.responses.create = async () => ({
      output: [plain, call],
      output_text: "",
      status: "completed",
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
    const result = await client._textSync(config(REASONING_MODEL, { replayReasoning: false }));
    if (!result.success) throw new Error(result.error);
    expect(result.value.reasoning).toBe("plan");
    expect(result.value.reasoningRecord).toBeUndefined();
  });

  it("reads reasoning items into a record", async () => {
    const client = provider(REASONING_MODEL);
    (client as any).client.responses.create = async () => ({
      output: [item, call],
      output_text: "",
      status: "completed",
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
    const result = await client._textSync(config(REASONING_MODEL));
    if (!result.success) throw new Error(result.error);
    expect(result.value.reasoning).toBe("plan");
    expect(result.value.reasoningRecord).toEqual({
      provider: "openai-responses",
      model: REASONING_MODEL,
      text: "",
      format: "responsesItems",
      responsesItems: [{ item, followedBy: "c1" }],
    });
  });

  it("a streamed reply keeps the reasoning item", async () => {
    const client = provider(REASONING_MODEL);
    (client as any).client.responses.create = async () => {
      async function* gen() {
        yield { type: "response.output_item.done", item };
        yield { type: "response.output_item.done", item: call };
        yield {
          type: "response.completed",
          response: { status: "completed", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
        };
      }
      return gen();
    };
    let done: any;
    for await (const chunk of client._textStream(config(REASONING_MODEL))) {
      if (chunk.type === "done") done = chunk;
    }
    expect(done.result.reasoningRecord.responsesItems).toEqual([{ item, followedBy: "c1" }]);
  });

  it("the item goes back before the function call", () => {
    const record = {
      provider: "openai-responses",
      model: REASONING_MODEL,
      text: "",
      format: "responsesItems" as const,
      responsesItems: [{ item, followedBy: "c1" }],
    };
    const request = build(REASONING_MODEL, {
      messages: [
        userMessage("hi"),
        assistantMessage(null, { reasoning: record, toolCalls: [new ToolCall("c1", "ls", {})] }),
      ],
    });
    expect(request.input.map((entry: any) => entry.type)).toEqual(["message", "reasoning", "function_call"]);
  });
});

describe("SmolOpenAiResponses reasoning summaries", () => {
  it("asks for a summary on a reasoning model", () => {
    expect(build(REASONING_MODEL, { reasoningSummary: true }).reasoning).toEqual({ summary: "auto" });
  });

  it("keeps the effort when it asks for a summary", () => {
    expect(build(REASONING_MODEL, { reasoningSummary: true, reasoningEffort: "high" }).reasoning).toEqual({
      effort: "high",
      summary: "auto",
    });
  });

  it("asks for a summary even when records are not sent back", () => {
    expect(build(REASONING_MODEL, { reasoningSummary: true, replayReasoning: false }).reasoning).toEqual({
      summary: "auto",
    });
  });

  // Guards: these pass before and after the option existed.
  it("leaves a model that does not reason alone", () => {
    expect("reasoning" in build(PLAIN_MODEL, { reasoningSummary: true })).toBe(false);
  });

  it("sends no summary when the option is off", () => {
    expect(build(REASONING_MODEL, { reasoningEffort: "high" }).reasoning).toEqual({ effort: "high" });
  });

  it("lets rawAttributes replace the reasoning object", () => {
    const request = build(REASONING_MODEL, {
      reasoningSummary: true,
      rawAttributes: { reasoning: { effort: "low" } },
    });
    expect(request.reasoning).toEqual({ effort: "low" });
  });
});

// A reply can hold reasoning before a note and more before the answer. The
// note is left out of `output`, so its reasoning has nothing to go before.
describe("SmolOpenAiResponses reasoning before a progress note", () => {
  const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
  const reasoning = (id: string) => ({ ...item, id });
  const message = (text: string, phase: string) => ({
    type: "message",
    phase,
    content: [{ type: "output_text", text }],
  });
  const note = message("Looking it up.", "commentary");
  const answer = message("It is 26.", "final_answer");

  async function synced(output: any[]): Promise<PromptResult> {
    const client = provider(REASONING_MODEL);
    (client as any).client.responses.create = async () => ({ output, status: "completed", usage });
    const result = await client._textSync(config(REASONING_MODEL));
    if (!result.success) throw new Error(result.error);
    return result.value;
  }

  async function streamed(output: any[]): Promise<PromptResult> {
    const client = provider(REASONING_MODEL);
    (client as any).client.responses.create = async () => {
      async function* events() {
        for (const [output_index, finished] of output.entries()) {
          yield { type: "response.output_item.done", output_index, item: finished };
        }
        yield { type: "response.completed", response: { status: "completed", output, usage } };
      }
      return events();
    };
    for await (const chunk of client._textStream(config(REASONING_MODEL))) {
      if (chunk.type === "done") return chunk.result;
    }
    throw new Error("the stream did not finish");
  }

  /** What the reply's message sends on the next request, by id or text. */
  function sentBack(result: PromptResult): string[] {
    const reply = assistantMessage(result.output, {
      reasoning: result.reasoningRecord,
      commentary: result.commentary,
      phase: result.phase,
      toolCalls: result.toolCalls,
    });
    const { input } = build(REASONING_MODEL, { messages: [reply] });
    return input.map((sent: any) => sent.id ?? sent.content ?? sent.call_id);
  }

  const paths = [
    { path: "sync", read: synced },
    { path: "stream", read: streamed },
  ];

  // A reply with a web search between the two goes back whole instead. See
  // openaiResponses.search.test.ts.
  it.each(paths)("goes back only with the answer it led to ($path)", async ({ read }) => {
    const result = await read([reasoning("rs_note"), note, reasoning("rs_answer"), answer]);
    expect(sentBack(result)).toEqual(["Looking it up.", "rs_answer", "It is 26."]);
  });

  it.each(paths)("is not moved to an answer right after the note ($path)", async ({ read }) => {
    const result = await read([reasoning("rs_note"), note, answer]);
    expect(sentBack(result)).toEqual(["Looking it up.", "It is 26."]);
  });

  it.each(paths)("goes back with a note that is the output ($path)", async ({ read }) => {
    const result = await read([reasoning("rs_note"), note, call]);
    expect(sentBack(result).slice(0, 2)).toEqual(["rs_note", "Looking it up."]);
  });

  it("reads a label that the finished message does not repeat", async () => {
    const client = provider(REASONING_MODEL);
    const unlabeled = { ...note, phase: undefined };
    (client as any).client.responses.create = async () => {
      async function* events() {
        yield { type: "response.output_item.done", output_index: 0, item: reasoning("rs_note") };
        yield { type: "response.output_item.added", output_index: 1, item: { ...note, content: [] } };
        yield { type: "response.output_item.done", output_index: 1, item: unlabeled };
        yield { type: "response.output_item.done", output_index: 2, item: answer };
        yield { type: "response.completed", response: { status: "completed", output: [], usage } };
      }
      return events();
    };
    let result: PromptResult | undefined;
    for await (const chunk of client._textStream(config(REASONING_MODEL))) {
      if (chunk.type === "done") result = chunk.result;
    }
    expect(sentBack(result!)).toEqual(["Looking it up.", "It is 26."]);
  });

  it.each(paths)("keeps all the reasoning text for logs ($path)", async ({ read }) => {
    const result = await read([reasoning("rs_note"), note, reasoning("rs_answer"), answer]);
    expect(result.reasoning).toBe("plan\n\nplan");
  });
});

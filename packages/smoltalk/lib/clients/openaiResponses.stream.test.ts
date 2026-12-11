import { describe, it, expect } from "vitest";
import { SmolOpenAiResponses } from "./openaiResponses.js";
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
  (provider as any).client.responses.stream = () => {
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

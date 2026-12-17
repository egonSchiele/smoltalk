import { describe, expect, it } from "vitest";
import { userMessage } from "../classes/message/index.js";
import type { PromptResult, SmolConfig, StreamChunk } from "../types.js";
import type { ResponsesText } from "../util/responsesText.js";
import type { ResponsesOutputItem } from "./logprobs.js";
import { SmolOpenAiResponses } from "./openaiResponses.js";
import { SmolOpenAiSubscription } from "./openaiSubscription.js";
import { messageItem, RESPONSES_TEXT_CASES } from "../util/responsesTextFixtures.js";

const CONFIG: SmolConfig = {
  model: "gpt-5.4-mini",
  messages: [userMessage("hi")],
  apiKey: { openAi: "k", openAiSubscription: "t" },
};

const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
const finished = (output: ResponsesOutputItem[]) => ({
  type: "response.completed",
  response: { status: "completed", output, usage },
});
const cutOff = {
  type: "response.incomplete",
  response: {
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
    output: [],
    usage,
  },
};

/** The events that start a message and write its text, up to the point
 *  where it is finished. */
function writing(item: ResponsesOutputItem): any[] {
  const [part] = item.content ?? [];
  return [
    { type: "response.output_item.added", item: { ...item, content: [] } },
    { type: "response.output_text.delta", content_index: 0, delta: part.text },
  ];
}

/** Every event of a message. */
function whole(item: ResponsesOutputItem): any[] {
  const [part] = item.content ?? [];
  return [
    ...writing(item),
    { type: "response.output_text.done", content_index: 0, logprobs: part.logprobs },
    { type: "response.output_item.done", item },
  ];
}

function withReply<Client extends SmolOpenAiResponses>(client: Client, reply: unknown): Client {
  (client as any).client.responses.create = async () => reply;
  return client;
}

async function* eventStream(events: any[]) {
  yield* events;
}

async function chunksOf(events: any[]): Promise<StreamChunk[]> {
  const client = withReply(new SmolOpenAiResponses(CONFIG), eventStream(events));
  const chunks: StreamChunk[] = [];
  for await (const chunk of client._textStream(CONFIG)) {
    chunks.push(chunk);
  }
  return chunks;
}

async function streamed(events: any[]): Promise<PromptResult> {
  const last = (await chunksOf(events)).at(-1);
  if (last?.type !== "done") {
    throw new Error("the stream did not finish");
  }
  return last.result;
}

async function synced(client: SmolOpenAiResponses, reply: unknown): Promise<PromptResult> {
  const result = await withReply(client, reply)._textSync(CONFIG);
  if (!result.success) {
    throw new Error(result.error);
  }
  return result.value;
}

/** The part of a result these tests are about. */
function textOf({ output, commentary, logprobs }: PromptResult): ResponsesText {
  return { output, commentary, logprobs };
}

describe.each(RESPONSES_TEXT_CASES)("a Responses reply: $name", ({ messages, expected }) => {
  const events = [...messages.flatMap(whole), finished(messages)];

  it("from the sync path", async () => {
    const reply = { status: "completed", output: messages, usage };
    const result = await synced(new SmolOpenAiResponses(CONFIG), reply);
    expect(textOf(result)).toEqual(expected);
  });

  it("from the stream path", async () => {
    expect(textOf(await streamed(events))).toEqual(expected);
  });

  it("from the ChatGPT plan's client", async () => {
    const result = await synced(new SmolOpenAiSubscription(CONFIG), eventStream(events));
    expect(textOf(result)).toEqual(expected);
  });
});

describe("a streamed Responses reply", () => {
  const note = messageItem("I'm looking it up.", { phase: "commentary" });
  const answer = messageItem("It is 26.", { phase: "final_answer" });

  it("sends a note as commentary chunks and the answer as text", async () => {
    const chunks = await chunksOf([...whole(note), ...whole(note), ...whole(answer), finished([])]);
    expect(chunks.map((chunk) => chunk.type)).toEqual(["commentary", "commentary", "text", "done"]);
    expect(chunks[0]).toEqual({ type: "commentary", text: "I'm looking it up." });
  });

  it("gives a note beside a function call as the output", async () => {
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "add", arguments: "{}" };
    const result = await streamed([
      ...whole(note),
      { type: "response.output_item.done", item: call },
      finished([]),
    ]);
    expect(textOf(result)).toEqual({ output: "I'm looking it up." });
    expect(result.toolCalls.map((toolCall) => toolCall.name)).toEqual(["add"]);
  });

  it("reads a label that comes only when the message is finished", async () => {
    const [added, ...rest] = whole(note);
    const unlabeled = { ...added, item: { ...added.item, phase: undefined } };
    const chunks = await chunksOf([unlabeled, ...rest, ...whole(answer), finished([])]);
    expect(chunks.map((chunk) => chunk.type)).toEqual(["text", "text", "done"]);
    const result = await streamed([unlabeled, ...rest, ...whole(answer), finished([])]);
    expect(textOf(result)).toEqual({ output: "It is 26.", commentary: ["I'm looking it up."] });
  });

  it("keeps scores that only the text's own event has", async () => {
    const scored = messageItem("It is 26.", { phase: "final_answer", scored: true });
    const events = whole(scored).map((event) =>
      event.type === "response.output_item.done" ? { ...event, item: answer } : event,
    );
    const result = await streamed([...events, finished([])]);
    expect(result.logprobs).toEqual([{ token: "It is 26.", logprob: -0.1 }]);
  });

  it("keeps the part of the answer that came before a cut-off", async () => {
    const result = await streamed([...whole(note), ...writing(answer), cutOff]);
    expect(textOf(result)).toEqual({ output: "It is 26.", commentary: ["I'm looking it up."] });
    expect(result.stopReason).toBe("length");
  });

  it("gives a note that was cut off as the output, once", async () => {
    const result = await streamed([...writing(note), cutOff]);
    expect(textOf(result)).toEqual({ output: "I'm looking it up." });
    expect(result.stopReason).toBe("length");
  });
});

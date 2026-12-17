import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assistantMessage, messageFromJSON, userMessage } from "../classes/message/index.js";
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
function writing(item: ResponsesOutputItem, output_index: number): any[] {
  const [part] = item.content ?? [];
  return [
    { type: "response.output_item.added", output_index, item: { ...item, content: [] } },
    { type: "response.output_text.delta", output_index, content_index: 0, delta: part.text },
  ];
}

/** Every event of a message. */
function whole(item: ResponsesOutputItem, output_index: number): any[] {
  const [part] = item.content ?? [];
  return [
    ...writing(item, output_index),
    { type: "response.output_text.done", output_index, content_index: 0, logprobs: part.logprobs },
    { type: "response.output_item.done", output_index, item },
  ];
}

/** `events` with `item` as the finished message. */
function finishedAs(events: any[], item: ResponsesOutputItem): any[] {
  return events.map((event) =>
    event.type === "response.output_item.done" ? { ...event, item } : event,
  );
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
function textOf({ output, commentary, phase, logprobs }: PromptResult): ResponsesText {
  return { output, commentary, phase, logprobs };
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
    const chunks = await chunksOf([
      ...whole(note, 0),
      ...whole(note, 1),
      ...whole(answer, 2),
      finished([]),
    ]);
    expect(chunks.map((chunk) => chunk.type)).toEqual(["commentary", "commentary", "text", "done"]);
    expect(chunks[0]).toEqual({ type: "commentary", text: "I'm looking it up." });
  });

  it("gives a note beside a function call as the output", async () => {
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "add", arguments: "{}" };
    const result = await streamed([
      ...whole(note, 0),
      { type: "response.output_item.done", output_index: 1, item: call },
      finished([]),
    ]);
    expect(textOf(result)).toEqual({
      output: "I'm looking it up.",
      phase: "commentary",
    });
    expect(result.toolCalls.map((toolCall) => toolCall.name)).toEqual(["add"]);
  });

  it("reads a label that comes only when the message is finished", async () => {
    const [added, ...rest] = whole(note, 0);
    const unlabeled = { ...added, item: { ...added.item, phase: undefined } };
    const chunks = await chunksOf([unlabeled, ...rest, ...whole(answer, 1), finished([])]);
    expect(chunks.map((chunk) => chunk.type)).toEqual(["text", "text", "done"]);
    const result = await streamed([unlabeled, ...rest, ...whole(answer, 1), finished([])]);
    expect(textOf(result)).toEqual({
      output: "It is 26.",
      commentary: ["I'm looking it up."],
      phase: "final_answer",
    });
  });

  it("keeps scores that only the text's own event has", async () => {
    const scored = messageItem("It is 26.", { phase: "final_answer", scored: true });
    const result = await streamed([...finishedAs(whole(scored, 0), answer), finished([])]);
    expect(result.logprobs).toEqual([{ token: "It is 26.", logprob: -0.1 }]);
  });

  it.each([
    { name: "has no text", item: { ...answer, content: [] } },
    { name: "has no content", item: { type: "message", phase: "final_answer" } },
    { name: "has its text in another place", item: { ...answer, content: [{ type: "refusal" }, ...answer.content!] } },
  ])("keeps what was streamed when the finished message $name", async ({ item }) => {
    const scored = messageItem("It is 26.", { phase: "final_answer", scored: true });
    const result = await streamed([...finishedAs(whole(scored, 0), item), finished([])]);
    expect(textOf(result)).toEqual({
      output: "It is 26.",
      phase: "final_answer",
      logprobs: [{ token: "It is 26.", logprob: -0.1 }],
    });
  });

  it("takes the text from a finished message that was not streamed", async () => {
    const [added, , , done] = whole(answer, 0);
    expect(textOf(await streamed([added, done, finished([])]))).toEqual({
      output: "It is 26.",
      phase: "final_answer",
    });
  });

  it("keeps a label the finished message does not repeat", async () => {
    const unlabeled = { ...note, phase: undefined };
    const result = await streamed([
      ...finishedAs(whole(note, 0), unlabeled),
      ...whole(answer, 1),
      finished([]),
    ]);
    expect(textOf(result)).toEqual({
      output: "It is 26.",
      commentary: ["I'm looking it up."],
      phase: "final_answer",
    });
  });

  it("keeps a message that is never finished when the next one starts", async () => {
    const result = await streamed([...writing(note, 0), ...whole(answer, 1), finished([])]);
    expect(textOf(result)).toEqual({
      output: "It is 26.",
      commentary: ["I'm looking it up."],
      phase: "final_answer",
    });
  });

  it("keeps apart two messages written at the same time", async () => {
    const [noteAdded, noteDelta, ...noteRest] = whole(note, 0);
    const [answerAdded, answerDelta] = writing(answer, 1);
    const events = [noteAdded, answerAdded, noteDelta, answerDelta, ...noteRest, cutOff];
    const chunks = await chunksOf(events);
    expect(chunks.map((chunk) => chunk.type)).toEqual(["commentary", "text", "done"]);
    const result = await streamed(events);
    expect(textOf(result)).toEqual({
      output: "It is 26.",
      commentary: ["I'm looking it up."],
      phase: "final_answer",
    });
  });

  it("counts a message once when its end is sent twice", async () => {
    const events = whole(answer, 0);
    expect(textOf(await streamed([...events, events.at(-1), finished([])]))).toEqual({
      output: "It is 26.",
      phase: "final_answer",
    });
  });

  it("joins text from a server that sends no positions", async () => {
    const delta = (text: string) => ({
      type: "response.output_text.delta",
      content_index: null,
      delta: text,
    });
    expect(textOf(await streamed([delta("It is "), delta("26."), finished([])]))).toEqual({
      output: "It is 26.",
    });
  });

  it("keeps the part of the answer that came before a cut-off", async () => {
    const result = await streamed([...whole(note, 0), ...writing(answer, 1), cutOff]);
    expect(textOf(result)).toEqual({
      output: "It is 26.",
      commentary: ["I'm looking it up."],
      phase: "final_answer",
    });
    expect(result.stopReason).toBe("length");
  });

  it("gives a note that was cut off as the output, once", async () => {
    const result = await streamed([...writing(note, 0), cutOff]);
    expect(textOf(result)).toEqual({
      output: "I'm looking it up.",
      phase: "commentary",
    });
    expect(result.stopReason).toBe("length");
  });
});

describe("a reply with notes, sent back on the next request", () => {
  const note = messageItem("I'm looking it up.", { phase: "commentary" });
  const answer = messageItem("It is 26.", { phase: "final_answer" });
  const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "add", arguments: "{}" };

  /** What the next request sends for the reply `output`, after the message
   *  was saved and loaded. */
  async function sentBack(output: any[]): Promise<any[]> {
    const client = new SmolOpenAiResponses(CONFIG);
    const result = await synced(client, { status: "completed", output, usage });
    const reply = assistantMessage(result.output, {
      commentary: result.commentary,
      phase: result.phase,
      toolCalls: result.toolCalls,
    });
    const loaded = messageFromJSON(JSON.parse(JSON.stringify(reply)));
    return (client as any).buildRequest({ ...CONFIG, messages: [loaded] }).input;
  }

  const sent = (content: string, phase?: string) => ({
    type: "message",
    role: "assistant",
    content,
    ...(phase === undefined ? {} : { phase }),
  });

  it("has each note and the answer as messages of their own, labeled", async () => {
    expect(await sentBack([note, note, answer])).toEqual([
      sent("I'm looking it up.", "commentary"),
      sent("I'm looking it up.", "commentary"),
      sent("It is 26.", "final_answer"),
    ]);
  });

  it("labels a note beside a function call", async () => {
    const [message, functionCall] = await sentBack([note, call]);
    expect(message).toEqual(sent("I'm looking it up.", "commentary"));
    expect(functionCall.type).toBe("function_call");
  });

  it("sends no label when the model gave none", async () => {
    expect(await sentBack([messageItem("It is 26.")])).toEqual([sent("It is 26.")]);
  });

  it("keeps the notes and labels when smoltalk asks for a reply again", async () => {
    const replies = ['{"n":"bad"}', '{"n":26}'].map((text) => [
      note,
      messageItem(text, { phase: "final_answer" }),
    ]);
    const client = new SmolOpenAiResponses(CONFIG);
    const requests: any[] = [];
    (client as any).client.responses.create = async (request: any) => {
      requests.push(request);
      return { status: "completed", output: replies[requests.length - 1], usage };
    };
    const result = await client.textSync({
      ...CONFIG,
      responseFormat: z.object({ n: z.number() }),
      responseFormatOptions: { strict: true, numRetries: 2 },
    });

    expect(result.success && result.value.output).toEqual({ n: 26 });
    expect(requests).toHaveLength(2);
    expect(requests[1].input.slice(1, 3)).toEqual([
      sent("I'm looking it up.", "commentary"),
      sent('{"n":"bad"}', "final_answer"),
    ]);
  });

  it("sends other providers the answer alone", () => {
    const reply = assistantMessage("It is 26.", { commentary: ["One."], phase: "final_answer" });
    expect(reply.toOpenAIMessage()).toEqual(assistantMessage("It is 26.").toOpenAIMessage());
    expect(reply.toAnthropicMessage()).toEqual(assistantMessage("It is 26.").toAnthropicMessage());
    expect(reply.toGoogleMessage()).toEqual(assistantMessage("It is 26.").toGoogleMessage());
    expect(reply.toOllamaMessage()).toEqual(assistantMessage("It is 26.").toOllamaMessage());
  });
});

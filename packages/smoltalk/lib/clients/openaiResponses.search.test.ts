import { describe, expect, it } from "vitest";
import { assistantMessage, messageFromJSON, userMessage } from "../classes/message/index.js";
import { ToolCall } from "../classes/ToolCall.js";
import type { AssistantMessage } from "../classes/message/index.js";
import type { PromptResult, SmolConfig } from "../types.js";
import { SmolOpenAiResponses } from "./openaiResponses.js";

// A reply that searched the web goes back whole, so the model can see that
// it searched. See "The Responses API" in CLAUDE.md.

const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
const CONFIG = {
  model: "gpt-5-mini",
  provider: "openai-responses",
  apiKey: { openAi: "k" },
  messages: [userMessage("hi")],
} as SmolConfig;

const reasoning = (name: string) => ({
  type: "reasoning",
  id: `rs_${name}`,
  encrypted_content: name,
  summary: [],
});
const message = (text: string, phase: string, annotations: unknown[] = []) => ({
  type: "message",
  id: `msg_${text}`,
  role: "assistant",
  status: "completed",
  phase,
  content: [{ type: "output_text", text, annotations, logprobs: [] }],
});
const search = {
  type: "web_search_call",
  id: "ws_1",
  status: "completed",
  action: { type: "search", query: "node lts" },
};
const call = {
  type: "function_call",
  id: "fc_1",
  call_id: "c1",
  name: "save",
  arguments: '{"version":"26"}',
  status: "completed",
};
const citation = { type: "url_citation", url: "https://nodejs.org", title: "Node", start_index: 0, end_index: 5 };

const checking = message("I'll check.", "commentary");
const confirmed = message("Confirmed, saving.", "commentary");
const answer = message("It is 26.", "final_answer", [citation]);

/** The reply that looped: a search between two notes, then a tool call. */
const LOOPED = [reasoning("note"), checking, reasoning("search"), search, reasoning("call"), confirmed, call];
const ANSWERED = [reasoning("search"), search, checking, search, reasoning("answer"), answer];

async function synced(output: unknown[]): Promise<PromptResult> {
  const client = new SmolOpenAiResponses(CONFIG);
  (client as any).client.responses.create = async () => ({ output, status: "completed", usage });
  const result = await client._textSync(CONFIG);
  if (!result.success) throw new Error(result.error);
  return result.value;
}

/** Streams `output`. The finished response has no items, as on a ChatGPT
 *  plan. */
async function streamed(output: any[]): Promise<PromptResult> {
  const client = new SmolOpenAiResponses(CONFIG);
  (client as any).client.responses.create = async () => {
    async function* events() {
      for (const [output_index, item] of output.entries()) {
        if (item.type === "message") {
          yield { type: "response.output_item.added", output_index, item: { ...item, content: [] } };
          yield { type: "response.output_text.delta", output_index, content_index: 0, delta: item.content[0].text };
        }
        yield { type: "response.output_item.done", output_index, item };
      }
      yield { type: "response.completed", response: { status: "completed", output: [], usage } };
    }
    return events();
  };
  for await (const chunk of client._textStream(CONFIG)) {
    if (chunk.type === "done") return chunk.result;
  }
  throw new Error("the stream did not finish");
}

/** The message a caller keeps for a result, saved and loaded. */
function kept(result: PromptResult, changes: Record<string, unknown> = {}): AssistantMessage {
  const options = {
    toolCalls: result.toolCalls,
    reasoning: result.reasoningRecord,
    commentary: result.commentary,
    phase: result.phase,
    ...changes,
  };
  const content = "content" in changes ? (changes.content as string) : result.output;
  return messageFromJSON(JSON.parse(JSON.stringify(assistantMessage(content, options)))) as AssistantMessage;
}

function sentBack(reply: AssistantMessage, extra: Partial<SmolConfig> = {}): any[] {
  const config = { ...CONFIG, ...extra } as SmolConfig;
  const client = new SmolOpenAiResponses(config);
  return (client as any).buildRequest({ ...config, messages: [reply] }).input;
}

/** One word for each item sent back. */
function outline(items: any[]): string[] {
  return items.map((item) => {
    if (item.type === "reasoning") return `reasoning:${item.encrypted_content}`;
    if (item.type === "function_call") return `call:${item.call_id}`;
    if (item.type !== "message") return item.type;
    return typeof item.content === "string" ? item.content : item.content[0].text;
  });
}

const paths = [
  { path: "sync", read: synced },
  { path: "stream", read: streamed },
];

describe.each(paths)("a reply that searched the web, sent back ($path)", ({ read }) => {
  it("has every item in its order, with a tool call", async () => {
    expect(outline(sentBack(kept(await read(LOOPED))))).toEqual([
      "reasoning:note",
      "I'll check.",
      "reasoning:search",
      "web_search_call",
      "reasoning:call",
      "Confirmed, saving.",
      "call:c1",
    ]);
  });

  it("has every item in its order, with an answer", async () => {
    expect(outline(sentBack(kept(await read(ANSWERED))))).toEqual([
      "reasoning:search",
      "web_search_call",
      "I'll check.",
      "web_search_call",
      "reasoning:answer",
      "It is 26.",
    ]);
  });

  it("reports the search as a hosted tool result", async () => {
    const [result] = (await read(ANSWERED)).hostedToolResults ?? [];
    expect(result).toMatchObject({ queries: ["node lts", "node lts"], callCount: 2 });
    expect(result.citations?.[0].url).toBe("https://nodejs.org");
  });

  it("keeps labels and citations, and sends no ids", async () => {
    const items = sentBack(kept(await read(ANSWERED)));
    expect(items.some((item) => "id" in item)).toBe(false);
    expect(items.at(-1)).toMatchObject({
      phase: "final_answer",
      content: [{ text: "It is 26.", annotations: [citation] }],
    });
    expect(items[1].action).toEqual({ type: "search", query: "node lts" });
  });
});

describe("a reply that searched the web, sent back after a change", () => {
  it("keeps the search and leaves out reasoning for another model", async () => {
    const reply = kept(await synced(LOOPED));
    expect(outline(sentBack(reply, { model: "gpt-4.1-mini" }))).toEqual([
      "I'll check.",
      "web_search_call",
      "Confirmed, saving.",
      "call:c1",
    ]);
  });

  it("keeps the search and leaves out reasoning when replay is off", async () => {
    const reply = kept(await synced(LOOPED));
    expect(outline(sentBack(reply, { replayReasoning: false }))).toContain("web_search_call");
    expect(outline(sentBack(reply, { replayReasoning: false })).join()).not.toContain("reasoning");
  });

  it("leaves out a removed call and the reasoning that led to it", async () => {
    const reply = kept(await synced([checking, search, reasoning("call"), call]), { toolCalls: undefined });
    expect(outline(sentBack(reply))).toEqual(["I'll check.", "web_search_call"]);
  });

  it("sends a tool call as the message now has it", async () => {
    const toolCalls = [new ToolCall("c1", "save", { version: "27" })];
    const sent = sentBack(kept(await synced(LOOPED), { toolCalls })).at(-1);
    expect(JSON.parse(sent.arguments)).toEqual({ version: "27" });
  });

  it("sends changed text in place of the answer", async () => {
    const reply = kept(await synced(ANSWERED), { content: "It is 27." });
    expect(outline(sentBack(reply))).toEqual([
      "reasoning:search",
      "web_search_call",
      "I'll check.",
      "web_search_call",
      "reasoning:answer",
      "It is 27.",
    ]);
    expect(sentBack(reply).at(-1).phase).toBe("final_answer");
  });

  it("sends changed text when the reply ends with an empty message", async () => {
    const empty = { ...message("", "final_answer"), content: [] };
    const reply = kept(await synced([search, answer, empty]), { content: "It is 27." });
    expect(outline(sentBack(reply))).toEqual(["web_search_call", "It is 27."]);
  });

  it("sends text added to a reply that had none after its searches", async () => {
    const reply = kept(await synced([search, reasoning("call"), call]), { content: "Saving it." });
    expect(outline(sentBack(reply))).toEqual(["web_search_call", "Saving it.", "reasoning:call", "call:c1"]);
  });

  const NOTED = [reasoning("a"), checking, search, reasoning("b"), confirmed, reasoning("c"), answer];

  it("sends a changed note in place of the note", async () => {
    const reply = kept(await synced(NOTED), { commentary: ["[redacted]", "Confirmed, saving."] });
    const items = sentBack(reply);
    expect(outline(items)).toEqual([
      "reasoning:a",
      "[redacted]",
      "web_search_call",
      "reasoning:b",
      "Confirmed, saving.",
      "reasoning:c",
      "It is 26.",
    ]);
    expect(items[1].phase).toBe("commentary");
  });

  it("leaves out a removed note and the reasoning that led to it", async () => {
    const reply = kept(await synced(NOTED), { commentary: ["Confirmed, saving."] });
    expect(outline(sentBack(reply))).toEqual([
      "web_search_call",
      "reasoning:b",
      "Confirmed, saving.",
      "reasoning:c",
      "It is 26.",
    ]);
  });

  it("sends no notes for a message that has none", async () => {
    const reply = kept(await synced(NOTED), { commentary: undefined });
    expect(outline(sentBack(reply))).toEqual(["web_search_call", "reasoning:c", "It is 26."]);
  });

  it("takes trimmed text for the same text", async () => {
    const padded = message("It is 26.\n", "final_answer", [citation]);
    const reply = kept(await synced([search, padded]), { content: "It is 26." });
    expect(sentBack(reply).at(-1).content[0].annotations).toEqual([citation]);
  });

  it("leaves out reasoning that came back without its encrypted content", async () => {
    const { encrypted_content: _dropped, ...bare } = reasoning("search");
    expect(outline(sentBack(kept(await synced([bare, search, answer]))))).toEqual(["web_search_call", "It is 26."]);
  });

  it("sends another provider's client the message alone", async () => {
    const reply = kept(await synced(ANSWERED), { toolCalls: undefined });
    expect(reply.toOpenAIMessage()).toEqual(assistantMessage("It is 26.").toOpenAIMessage());
    const other = { provider: "my-server", model: "gpt-5-mini", replayRecords: true };
    expect(outline(reply.toOpenAIResponseInputItem(other) as any[])).toEqual(["I'll check.", "It is 26."]);
  });

  it("makes no such record for a reply with no search", async () => {
    const result = await synced([reasoning("answer"), answer]);
    expect(result.reasoningRecord?.format).toBe("responsesItems");
  });
});

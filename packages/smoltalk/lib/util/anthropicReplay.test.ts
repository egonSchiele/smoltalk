import { describe, it, expect } from "vitest";
import { ToolCall } from "../classes/ToolCall.js";
import { anthropicContentRecord, rebuildLosesOrder, replayAnthropicContent } from "./anthropicReplay.js";
import { webSearchReplyContent } from "./anthropicReplayFixtures.js";
import { ReasoningRecordSchema } from "../types.js";

const blocks = (...types: string[]) => types.map((type) => ({ type }));
const target = { provider: "anthropic", model: "claude-opus-5-5", replayRecords: true };

describe("rebuildLosesOrder", () => {
  it("is true for thinking around a hosted web search", () => {
    expect(
      rebuildLosesOrder(
        blocks("thinking", "server_tool_use", "web_search_tool_result", "thinking", "tool_use"),
      ),
    ).toBe(true);
  });

  it("is true for a redacted thinking block", () => {
    expect(rebuildLosesOrder(blocks("redacted_thinking", "tool_use"))).toBe(true);
  });

  it("is true for thinking then a web search, with no thinking after it", () => {
    expect(
      rebuildLosesOrder(blocks("thinking", "server_tool_use", "web_search_tool_result", "text")),
    ).toBe(true);
  });

  it("is true for thinking after text", () => {
    expect(rebuildLosesOrder(blocks("thinking", "text", "thinking", "tool_use"))).toBe(true);
  });

  it("is false for a web search with no thinking", () => {
    expect(rebuildLosesOrder(blocks("server_tool_use", "web_search_tool_result", "text"))).toBe(
      false,
    );
  });

  it("is false when every thinking block comes first", () => {
    expect(rebuildLosesOrder(blocks("thinking", "thinking", "text", "tool_use"))).toBe(false);
  });

  it("is false for text alone", () => {
    expect(rebuildLosesOrder(blocks("text"))).toBe(false);
  });
});

describe("anthropicContentRecord", () => {
  it("makes no record for a reply the rebuild gets right", () => {
    expect(anthropicContentRecord(blocks("thinking", "tool_use"), target)).toBeUndefined();
  });

  it("makes no record without a target", () => {
    expect(anthropicContentRecord(webSearchReplyContent(), undefined)).toBeUndefined();
  });

  it("keeps a copy of the web search reply's content", () => {
    const content = webSearchReplyContent();
    const record = anthropicContentRecord(content, target);
    expect(record).toMatchObject({
      provider: "anthropic",
      model: "claude-opus-5-5",
      text: "",
      format: "anthropicContent",
    });
    expect(record?.anthropicContent).toEqual(content);
    expect(record?.anthropicContent).not.toBe(content);
  });

  it("makes a record the schema accepts", () => {
    const record = anthropicContentRecord(webSearchReplyContent(), target);
    expect(ReasoningRecordSchema.safeParse(record).success).toBe(true);
  });
});

describe("replayAnthropicContent", () => {
  it("leaves out a search that never got its result, and keeps the others", () => {
    const content = webSearchReplyContent();
    const unanswered = { type: "server_tool_use", id: "srvtoolu_2", name: "web_search", input: { query: "more" } };
    const toolUse = content.at(-1);
    const replay = replayAnthropicContent({
      record: anthropicContentRecord([...content, unanswered], target)!,
      target,
      toolCalls: [new ToolCall(toolUse.id, toolUse.name, toolUse.input)],
      text: "",
    });
    expect(replay).toEqual({ blocks: content });
  });

  it("keeps the search a paused turn ends on", () => {
    const search = { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "q" } };
    const content = [{ type: "thinking", thinking: "t", signature: "s" }, search];
    const replay = replayAnthropicContent({
      record: { format: "anthropicContent", provider: target.provider, model: target.model, anthropicContent: content },
      target,
      toolCalls: [],
      text: "",
    });
    expect(replay).toEqual({ blocks: content });
  });
});

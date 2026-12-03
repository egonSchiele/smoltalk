import { describe, it, expect } from "vitest";
import { UserMessage } from "./UserMessage.js";
import { AssistantMessage } from "./AssistantMessage.js";
import { SystemMessage } from "./SystemMessage.js";
import { DeveloperMessage } from "./DeveloperMessage.js";
import { ToolMessage } from "./ToolMessage.js";
import { messageFromJSON } from "./index.js";
import { ToolCall } from "../ToolCall.js";
import { anthropicContentRecord } from "../../util/anthropicReplay.js";
import {
  webSearchReplyContent,
  webSearchReplyWithTextContent,
} from "../../util/anthropicReplayFixtures.js";

describe("UserMessage", () => {
  it("stores role, content, and name", () => {
    const msg = new UserMessage("hello", { name: "alice" });
    expect(msg.role).toBe("user");
    expect(msg.content).toBe("hello");
    expect(msg.name).toBe("alice");
  });

  describe("toJSON / fromJSON", () => {
    it("round-trips", () => {
      const original = new UserMessage("hi", { name: "bob" });
      const restored = UserMessage.fromJSON(original.toJSON());
      expect(restored.role).toBe("user");
      expect(restored.content).toBe("hi");
      expect(restored.name).toBe("bob");
    });

    it("handles missing name", () => {
      const original = new UserMessage("hi");
      const json = original.toJSON();
      expect(json.name).toBeUndefined();
      const restored = UserMessage.fromJSON(json);
      expect(restored.name).toBeUndefined();
    });
  });

  describe("toOpenAIMessage", () => {
    it("returns the correct format", () => {
      const msg = new UserMessage("hello");
      const openai = msg.toOpenAIMessage();
      expect(openai.role).toBe("user");
      expect(openai.content).toBe("hello");
    });
  });

  describe("toOpenAIResponseInputItem", () => {
    it("returns the correct format", () => {
      const msg = new UserMessage("hello");
      const item = msg.toOpenAIResponseInputItem() as any;
      expect(item.type).toBe("message");
      expect(item.role).toBe("user");
      expect(item.content).toBe("hello");
    });
  });

  describe("toGoogleMessage", () => {
    it("returns Content with text part", () => {
      const msg = new UserMessage("hello");
      const google = msg.toGoogleMessage();
      expect(google.role).toBe("user");
      expect(google.parts).toEqual([{ text: "hello" }]);
    });
  });

  describe("toOllamaMessage", () => {
    it("returns the correct format", () => {
      const msg = new UserMessage("hello");
      const ollama = msg.toOllamaMessage();
      expect(ollama.role).toBe("user");
      expect(ollama.content).toBe("hello");
    });
  });
});

describe("AssistantMessage", () => {
  it("stores string content", () => {
    const msg = new AssistantMessage("response text");
    expect(msg.role).toBe("assistant");
    expect(msg.content).toBe("response text");
  });

  it("returns empty string for null content", () => {
    const msg = new AssistantMessage(null);
    expect(msg.content).toBe("");
  });

  it("JSON-stringifies TextPart array content", () => {
    const parts = [{ type: "text" as const, text: "hello" }];
    const msg = new AssistantMessage(parts);
    expect(msg.content).toBe(JSON.stringify(parts));
  });

  it("stores tool calls", () => {
    const tc = new ToolCall("tc-1", "get_weather", { city: "NYC" });
    const msg = new AssistantMessage("here you go", { toolCalls: [tc] });
    expect(msg.toolCalls).toHaveLength(1);
    expect(msg.toolCalls![0].name).toBe("get_weather");
  });

  describe("toJSON / fromJSON", () => {
    it("round-trips with tool calls", () => {
      const tc = new ToolCall("tc-1", "add", { a: 1, b: 2 });
      const original = new AssistantMessage("result", {
        toolCalls: [tc],
        name: "bot",
        refusal: null,
      });
      const restored = AssistantMessage.fromJSON(original.toJSON());
      expect(restored.content).toBe("result");
      expect(restored.name).toBe("bot");
      expect(restored.toolCalls).toHaveLength(1);
      expect(restored.toolCalls![0].name).toBe("add");
      expect(restored.toolCalls![0].arguments).toEqual({ a: 1, b: 2 });
    });

    it("round-trips with null content", () => {
      const original = new AssistantMessage(null);
      const restored = AssistantMessage.fromJSON(original.toJSON());
      expect(restored._content).toBeNull();
      expect(restored.content).toBe("");
    });

    it("round-trips without tool calls", () => {
      const original = new AssistantMessage("just text");
      const restored = AssistantMessage.fromJSON(original.toJSON());
      expect(restored.toolCalls).toBeUndefined();
    });
  });

  describe("toOpenAIMessage", () => {
    it("includes tool_calls when present", () => {
      const tc = new ToolCall("tc-1", "fn", { x: 1 });
      const msg = new AssistantMessage("text", { toolCalls: [tc] });
      const openai = msg.toOpenAIMessage() as any;
      expect(openai.role).toBe("assistant");
      expect(openai.tool_calls).toHaveLength(1);
      expect(openai.tool_calls[0].function.name).toBe("fn");
    });
  });

  describe("toOpenAIResponseInputItem", () => {
    it("returns array with message and tool calls", () => {
      const tc = new ToolCall("tc-1", "fn", { x: 1 });
      const msg = new AssistantMessage("text", { toolCalls: [tc] });
      const items = msg.toOpenAIResponseInputItem() as any[];
      expect(Array.isArray(items)).toBe(true);
      expect(items).toHaveLength(2);
      expect(items[0].type).toBe("message");
      expect(items[1].type).toBe("function_call");
    });

    it("returns empty array for null content and no tool calls", () => {
      const msg = new AssistantMessage(null);
      const items = msg.toOpenAIResponseInputItem() as any[];
      expect(items).toEqual([]);
    });

    it("returns only tool calls when content is null", () => {
      const tc = new ToolCall("tc-1", "fn", {});
      const msg = new AssistantMessage(null, { toolCalls: [tc] });
      const items = msg.toOpenAIResponseInputItem() as any[];
      expect(items).toHaveLength(1);
      expect(items[0].type).toBe("function_call");
    });
  });

  describe("toGoogleMessage", () => {
    it("uses model role", () => {
      const msg = new AssistantMessage("hi");
      const google = msg.toGoogleMessage();
      expect(google.role).toBe("model");
    });

    it("includes text and function call parts", () => {
      const tc = new ToolCall("tc-1", "fn", { x: 1 });
      const msg = new AssistantMessage("hi", { toolCalls: [tc] });
      const google = msg.toGoogleMessage();
      expect(google.parts).toHaveLength(2);
      expect(google.parts[0]).toEqual({ text: "hi" });
      expect((google.parts[1] as any).functionCall.name).toBe("fn");
    });
  });

  describe("toOllamaMessage", () => {
    it("includes tool_calls", () => {
      const tc = new ToolCall("tc-1", "fn", { x: 1 });
      const msg = new AssistantMessage("text", { toolCalls: [tc] });
      const ollama = msg.toOllamaMessage();
      expect(ollama.role).toBe("assistant");
      expect(ollama.tool_calls).toHaveLength(1);
    });
  });

  describe("thinkingBlocks", () => {
    const blocks = [
      { text: "Let me think...", signature: "sig-abc" },
      { text: "Also considering...", signature: "sig-xyz" },
    ];

    it("stores thinking blocks", () => {
      const msg = new AssistantMessage("answer", { thinkingBlocks: blocks });
      expect(msg.thinkingBlocks).toEqual(blocks);
    });

    it("is undefined when not provided", () => {
      const msg = new AssistantMessage("answer");
      expect(msg.thinkingBlocks).toBeUndefined();
    });

    describe("toJSON / fromJSON", () => {
      it("round-trips thinking blocks", () => {
        const original = new AssistantMessage("answer", { thinkingBlocks: blocks });
        const restored = AssistantMessage.fromJSON(original.toJSON());
        expect(restored.thinkingBlocks).toEqual(blocks);
      });

      it("round-trips with undefined thinking blocks", () => {
        const original = new AssistantMessage("answer");
        const restored = AssistantMessage.fromJSON(original.toJSON());
        expect(restored.thinkingBlocks).toBeUndefined();
      });
    });

    describe("toGoogleMessage", () => {
      it("prepends thought parts before text part", () => {
        const msg = new AssistantMessage("answer", { thinkingBlocks: blocks });
        const google = msg.toGoogleMessage() as any;
        expect(google.parts).toHaveLength(3);
        expect(google.parts[0]).toEqual({
          thought: true,
          text: "Let me think...",
          thoughtSignature: "sig-abc",
        });
        expect(google.parts[1]).toEqual({
          thought: true,
          text: "Also considering...",
          thoughtSignature: "sig-xyz",
        });
        expect(google.parts[2]).toEqual({ text: "answer" });
      });

      it("prepends thought parts before function call parts", () => {
        const tc = new ToolCall("tc-1", "fn", { x: 1 });
        const msg = new AssistantMessage(null, {
          toolCalls: [tc],
          thinkingBlocks: [{ text: "thinking", signature: "sig-1" }],
        });
        const google = msg.toGoogleMessage() as any;
        expect(google.parts).toHaveLength(2);
        expect(google.parts[0].thoughtSignature).toBe("sig-1");
        expect(google.parts[1].functionCall.name).toBe("fn");
      });
    });

    describe("toAnthropicMessage", () => {
      it("prepends thinking blocks before text in array format", () => {
        const msg = new AssistantMessage("answer", {
          thinkingBlocks: [{ text: "hmm", signature: "sig-1" }],
        });
        const anthropic = msg.toAnthropicMessage() as any;
        expect(Array.isArray(anthropic.content)).toBe(true);
        expect(anthropic.content[0]).toEqual({
          type: "thinking",
          thinking: "hmm",
          signature: "sig-1",
        });
        expect(anthropic.content[1]).toEqual({ type: "text", text: "answer" });
      });

      it("prepends thinking blocks before tool_use blocks", () => {
        const tc = new ToolCall("tc-1", "fn", { x: 1 });
        const msg = new AssistantMessage(null, {
          toolCalls: [tc],
          thinkingBlocks: [{ text: "thinking", signature: "sig-2" }],
        });
        const anthropic = msg.toAnthropicMessage() as any;
        expect(anthropic.content[0].type).toBe("thinking");
        expect(anthropic.content[1].type).toBe("tool_use");
      });

      it("includes multiple thinking blocks in order", () => {
        const msg = new AssistantMessage("ok", { thinkingBlocks: blocks });
        const anthropic = msg.toAnthropicMessage() as any;
        expect(anthropic.content[0].thinking).toBe("Let me think...");
        expect(anthropic.content[1].thinking).toBe("Also considering...");
        expect(anthropic.content[2]).toEqual({ type: "text", text: "ok" });
      });

      it("uses string shorthand when no thinking blocks and no tool calls", () => {
        const msg = new AssistantMessage("just text");
        const anthropic = msg.toAnthropicMessage();
        expect(typeof anthropic.content).toBe("string");
      });
    });
  });
});

describe("SystemMessage", () => {
  it("stores string content", () => {
    const msg = new SystemMessage("You are helpful.");
    expect(msg.role).toBe("system");
    expect(msg.content).toBe("You are helpful.");
  });

  it("JSON-stringifies TextPart array content", () => {
    const parts = [{ type: "text" as const, text: "instructions" }];
    const msg = new SystemMessage(parts);
    expect(msg.content).toBe(JSON.stringify(parts));
  });

  describe("toJSON / fromJSON", () => {
    it("round-trips string content", () => {
      const original = new SystemMessage("be helpful", { name: "sys" });
      const restored = SystemMessage.fromJSON(original.toJSON());
      expect(restored.content).toBe("be helpful");
      expect(restored.name).toBe("sys");
    });

    it("round-trips TextPart array content", () => {
      const parts = [{ type: "text" as const, text: "abc" }];
      const original = new SystemMessage(parts);
      const json = original.toJSON();
      expect(json.content).toEqual(parts);
      const restored = SystemMessage.fromJSON(json);
      expect(restored._content).toEqual(parts);
    });
  });

  describe("toOpenAIResponseInputItem", () => {
    it("maps system to developer role", () => {
      const msg = new SystemMessage("instructions");
      const item = msg.toOpenAIResponseInputItem() as any;
      expect(item.type).toBe("message");
      expect(item.role).toBe("developer");
    });
  });

  describe("toGoogleMessage", () => {
    it("returns Content with system role", () => {
      const msg = new SystemMessage("instructions");
      const google = msg.toGoogleMessage();
      expect(google.role).toBe("system");
      expect(google.parts).toEqual([{ text: "instructions" }]);
    });
  });
});

describe("DeveloperMessage", () => {
  it("stores string content", () => {
    const msg = new DeveloperMessage("dev instructions");
    expect(msg.role).toBe("developer");
    expect(msg.content).toBe("dev instructions");
  });

  describe("toJSON / fromJSON", () => {
    it("round-trips", () => {
      const original = new DeveloperMessage("be concise");
      const restored = DeveloperMessage.fromJSON(original.toJSON());
      expect(restored.role).toBe("developer");
      expect(restored.content).toBe("be concise");
    });
  });

  describe("toOpenAIMessage", () => {
    it("returns developer role", () => {
      const msg = new DeveloperMessage("dev");
      const openai = msg.toOpenAIMessage() as any;
      expect(openai.role).toBe("developer");
    });
  });

  describe("toOpenAIResponseInputItem", () => {
    it("maps to developer role", () => {
      const msg = new DeveloperMessage("dev");
      const item = msg.toOpenAIResponseInputItem() as any;
      expect(item.role).toBe("developer");
    });
  });
});

describe("ToolMessage", () => {
  const opts = { tool_call_id: "tc-1", name: "get_weather" };

  it("stores content and tool_call_id", () => {
    const msg = new ToolMessage("sunny", opts);
    expect(msg.role).toBe("tool");
    expect(msg.content).toBe("sunny");
    expect(msg.tool_call_id).toBe("tc-1");
    expect(msg.name).toBe("get_weather");
  });

  describe("toJSON / fromJSON", () => {
    it("round-trips", () => {
      const original = new ToolMessage("result", opts);
      const restored = ToolMessage.fromJSON(original.toJSON());
      expect(restored.content).toBe("result");
      expect(restored.tool_call_id).toBe("tc-1");
      expect(restored.name).toBe("get_weather");
    });

    // A tool result is often a value, not text. A rebuilt message must hold
    // the same value the original held, so a thread that was saved and
    // rebuilt (a resumed run, a subthread) matches one that never was.
    it.each([
      ["a string", "sunny"],
      ["a text-part array", [{ type: "text", text: "sunny" }]],
      ["a text part with an extra field", [{ type: "text", text: "sunny", cache: "yes" }]],
      ["an array of records", [{ city: "Oslo", temp: 3 }, { city: "Rome", temp: 19 }]],
      ["an object", { city: "Oslo", temp: 3 }],
      ["a number", 42],
      ["a boolean", false],
      ["null", null],
    ])("keeps %s as it was", (_name, content) => {
      const original = new ToolMessage(content, opts);
      const restored = ToolMessage.fromJSON(JSON.parse(JSON.stringify(original.toJSON())));
      expect(restored.toJSON()).toEqual(original.toJSON());
      expect(restored.content).toBe(original.content);
    });
  });

  describe("toOpenAIMessage", () => {
    it("returns tool role with tool_call_id", () => {
      const msg = new ToolMessage("result", opts);
      const openai = msg.toOpenAIMessage() as any;
      expect(openai.role).toBe("tool");
      expect(openai.content).toBe("result");
      expect(openai.tool_call_id).toBe("tc-1");
    });
  });

  describe("toOpenAIResponseInputItem", () => {
    it("returns function_call_output format", () => {
      const msg = new ToolMessage("result", opts);
      const item = msg.toOpenAIResponseInputItem() as any;
      expect(item.type).toBe("function_call_output");
      expect(item.call_id).toBe("tc-1");
      expect(item.output).toBe("result");
    });
  });

  describe("toGoogleMessage", () => {
    it("returns user role with functionResponse", () => {
      const msg = new ToolMessage("result", opts);
      const google = msg.toGoogleMessage();
      expect(google.role).toBe("user");
      expect(google.parts).toHaveLength(1);
      const part = google.parts[0] as any;
      expect(part.functionResponse.name).toBe("get_weather");
      expect(part.functionResponse.response.result).toBe("result");
    });

    // Change 2: echo the tool_call_id as functionResponse.id so Gemini 3.5+ can
    // pair the response to its call by id, order-free.
    it("emits functionResponse.id when tool_call_id is set", () => {
      const msg = new ToolMessage("result", { tool_call_id: "tc-1", name: "get_weather" });
      const part = msg.toGoogleMessage().parts[0] as any;
      expect(part.functionResponse.id).toBe("tc-1");
    });

    // An empty id is noise Gemini 3 never issued — omit the key entirely.
    it("omits functionResponse.id when tool_call_id is empty", () => {
      const msg = new ToolMessage("result", { tool_call_id: "", name: "get_weather" });
      const part = msg.toGoogleMessage().parts[0] as any;
      expect("id" in part.functionResponse).toBe(false);
    });
  });

  describe("toOllamaMessage", () => {
    it("returns tool role with tool_name", () => {
      const msg = new ToolMessage("result", opts);
      const ollama = msg.toOllamaMessage() as any;
      expect(ollama.role).toBe("tool");
      expect(ollama.tool_name).toBe("get_weather");
      expect(ollama.content).toBe("result");
    });
  });
});

describe("messageFromJSON", () => {
  it("dispatches to UserMessage", () => {
    const msg = messageFromJSON({ role: "user", content: "hi" });
    expect(msg).toBeInstanceOf(UserMessage);
  });

  it("dispatches to AssistantMessage", () => {
    const msg = messageFromJSON({ role: "assistant", content: "hello" });
    expect(msg).toBeInstanceOf(AssistantMessage);
  });

  it("dispatches to SystemMessage", () => {
    const msg = messageFromJSON({ role: "system", content: "instructions" });
    expect(msg).toBeInstanceOf(SystemMessage);
  });

  it("dispatches to DeveloperMessage", () => {
    const msg = messageFromJSON({ role: "developer", content: "dev" });
    expect(msg).toBeInstanceOf(DeveloperMessage);
  });

  it("dispatches to ToolMessage", () => {
    const msg = messageFromJSON({
      role: "tool",
      content: "result",
      tool_call_id: "tc-1",
      name: "fn",
    });
    expect(msg).toBeInstanceOf(ToolMessage);
  });

  it("throws on unknown role", () => {
    expect(() => messageFromJSON({ role: "unknown", content: "" })).toThrow(
      /Unknown message/,
    );
  });
});

describe("toAnthropicMessage with an anthropicContent record", () => {
  const target = { provider: "anthropic", model: "claude-opus-5-5", replayRecords: true };

  /** The assistant message a client makes for `content`, as agency-lang
   *  builds it: tool calls, thinking blocks and the record. */
  function keptMessage(
    content: any[],
    options: { text?: string | Array<{ type: "text"; text: string }> | null; toolCalls?: ToolCall[] } = {},
  ): AssistantMessage {
    const toolCalls =
      options.toolCalls ??
      content
        .filter((block) => block.type === "tool_use")
        .map((block) => new ToolCall(block.id, block.name, block.input));
    const thinkingBlocks = content
      .filter((block) => block.type === "thinking")
      .map((block) => ({ text: block.thinking, signature: block.signature, provider: "anthropic" }));
    return new AssistantMessage(options.text ?? null, {
      toolCalls,
      thinkingBlocks,
      reasoning: anthropicContentRecord(content, target),
    });
  }

  const typesOf = (converted: any): string[] => converted.content.map((block: any) => block.type);

  function deepFreeze(value: any): any {
    if (value !== null && typeof value === "object") {
      Object.values(value).forEach(deepFreeze);
      Object.freeze(value);
    }
    return value;
  }

  it("sends the reply back as the API sent it", () => {
    const converted = keptMessage(webSearchReplyContent()).toAnthropicMessage(target);
    expect(converted.content).toEqual(webSearchReplyContent());
  });

  it("drops a tool call the message no longer has and keeps the rest in place", () => {
    const converted = keptMessage(webSearchReplyContent(), { toolCalls: [] }).toAnthropicMessage(
      target,
    );
    expect(converted.content).toEqual(
      webSearchReplyContent().filter((block) => block.type !== "tool_use"),
    );
  });

  it("takes a tool call's input from the message", () => {
    const converted: any = keptMessage(webSearchReplyContent(), {
      toolCalls: [new ToolCall("toolu_1", "fetchMarkdown", { baseUrl: "https://example.com" })],
    }).toAnthropicMessage(target);
    expect(converted.content.at(-1).input).toEqual({ baseUrl: "https://example.com" });
  });

  it("never changes the stored record", () => {
    const message = keptMessage(webSearchReplyContent());
    const first: any = message.toAnthropicMessage(target);
    first.content.at(-1).cache_control = { type: "ephemeral" };
    const second: any = message.toAnthropicMessage(target);
    expect(second.content.at(-1).cache_control).toBeUndefined();
    expect((message.reasoning?.anthropicContent?.at(-1) as any).cache_control).toBeUndefined();
  });

  it("converts a message whose record is frozen", () => {
    const message = keptMessage(webSearchReplyContent());
    deepFreeze(message.reasoning);
    expect(message.toAnthropicMessage(target).content).toEqual(webSearchReplyContent());
  });

  it("rebuilds a message whose text was edited", () => {
    const message = keptMessage(webSearchReplyContent());
    message.content = "edited";
    expect(typesOf(message.toAnthropicMessage(target))).toEqual([
      "thinking",
      "thinking",
      "text",
      "tool_use",
    ]);
  });

  it("rebuilds a message with a tool call the record lacks", () => {
    const content = webSearchReplyContent();
    const toolCalls = [
      new ToolCall("toolu_1", "fetchMarkdown", {}),
      new ToolCall("toolu_2", "lookup", {}),
    ];
    expect(typesOf(keptMessage(content, { toolCalls }).toAnthropicMessage(target))).toEqual([
      "thinking",
      "thinking",
      "tool_use",
      "tool_use",
    ]);
  });

  it("sends the list to another model of the same provider", () => {
    const converted = keptMessage(webSearchReplyContent()).toAnthropicMessage({
      ...target,
      model: "claude-sonnet-5-5",
    });
    expect(converted.content).toEqual(webSearchReplyContent());
  });

  it("sends the list when replaying records is off", () => {
    const converted = keptMessage(webSearchReplyContent()).toAnthropicMessage({
      ...target,
      replayRecords: false,
    });
    expect(converted.content).toEqual(webSearchReplyContent());
  });

  it("rebuilds for another provider", () => {
    const converted = keptMessage(webSearchReplyContent()).toAnthropicMessage({
      ...target,
      provider: "anthropic-vertex",
    });
    expect(typesOf(converted)).toEqual(["tool_use"]);
  });

  it("sends the list for a message whose text is a list of parts", () => {
    const content = webSearchReplyWithTextContent();
    const text = [{ type: "text" as const, text: "The program page is at cse.umn.edu." }];
    expect(keptMessage(content, { text }).toAnthropicMessage(target).content).toEqual(content);
  });

  it("sends the list for a message agency-lang rebuilt from trimmed text after removing a handoff call", () => {
    const content = webSearchReplyWithTextContent();
    content.find((block) => block.type === "text").text += "\n";
    // agency-lang's keepToolCalls: the trimmed text and the record, no tool
    // calls and no thinking blocks.
    const message = new AssistantMessage("The program page is at cse.umn.edu.", {
      reasoning: anthropicContentRecord(content, target),
    });
    expect(message.toAnthropicMessage(target).content).toEqual(
      content.filter((block) => block.type !== "tool_use"),
    );
  });

  it("sends the list after a round trip through JSON", () => {
    const restored = AssistantMessage.fromJSON(keptMessage(webSearchReplyContent()).toJSON());
    expect(restored.toAnthropicMessage(target).content).toEqual(webSearchReplyContent());
  });
});

import { describe, it, expect } from "vitest";
import { z } from "zod";
import { SmolAnthropic, TOOL_SWITCH_BETA } from "./anthropic.js";
import { assistantMessage, toolMessage, userMessage } from "../classes/message/index.js";
import { ToolCall } from "../classes/ToolCall.js";
import { anthropicResponse } from "../util/anthropicReplayFixtures.js";

const tool = (name: string) => ({ name, description: `The ${name} tool.`, schema: z.object({}) });
const read = tool("read");
const runOn = tool("runOn");
const startMachine = tool("startMachine");
const listIssues = tool("listIssues");

function clientFor(model: string): SmolAnthropic {
  return new SmolAnthropic({ model, apiKey: { anthropic: "test-key" }, messages: [] });
}

function build(model: string, config: any) {
  return (clientFor(model) as any).buildRequest({ model, ...config });
}

const switchMessages = (messages: any[]) => messages.filter((m) => m.role === "system");

describe("SmolAnthropic.buildRequest with hidden tools", () => {
  const model = "claude-haiku-5-5";

  it("sends front tools as usual and the catalog with defer_loading, after them", () => {
    const { tools } = build(model, {
      messages: [userMessage("hi")],
      tools: [read, runOn],
      hiddenTools: [runOn, startMachine],
    });
    expect(tools.map((t: any) => [t.name, t.defer_loading ?? false])).toEqual([
      ["read", false],
      ["runOn", true],
      ["startMachine", true],
    ]);
  });

  it("puts the cache mark on the last tool that is not hidden", () => {
    const { tools } = build(model, {
      messages: [userMessage("hi")],
      tools: [read, runOn],
      hiddenTools: [runOn, startMachine],
    });
    expect(tools[0].cache_control).toEqual({ type: "ephemeral" });
    expect(tools.slice(1).every((t: any) => t.cache_control === undefined)).toBe(true);
  });

  it("puts web search between the front tools and the hidden ones, with the cache mark", () => {
    const { tools } = build(model, {
      messages: [userMessage("hi")],
      tools: [read],
      hostedTools: ["web_search"],
      hiddenTools: [runOn],
    });
    expect(tools.map((t: any) => t.name)).toEqual(["read", "web_search", "runOn"]);
    expect(tools[0].cache_control).toBeUndefined();
    expect(tools[1].cache_control).toEqual({ type: "ephemeral" });
  });

  it("puts a switch message right after the user message that carries it", () => {
    const { messages } = build(model, {
      messages: [userMessage("start a machine", { toolChange: { added: ["runOn"], removed: [] } })],
      tools: [read, runOn],
      hiddenTools: [runOn],
    });
    expect(messages.map((m: any) => m.role)).toEqual(["user", "system"]);
    expect(messages[1].content).toEqual([
      { type: "tool_addition", tool: { type: "tool_reference", name: "runOn" } },
    ]);
  });

  it("puts the switch after the whole run of user-role messages that holds its carrier", () => {
    const call = new ToolCall("call_1", "read", {});
    const { messages } = build(model, {
      messages: [
        userMessage("go"),
        assistantMessage("", { toolCalls: [call] }),
        toolMessage("file text", {
          tool_call_id: "call_1",
          name: "read",
          toolChange: { added: [], removed: ["runOn"] },
        }),
        userMessage("and then this"),
      ],
      tools: [read],
      hiddenTools: [runOn],
    });
    expect(messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user", "system"]);
    expect(messages[3].content).toEqual([
      { type: "tool_removal", tool: { type: "tool_reference", name: "runOn" } },
    ]);
  });

  it("writes one switch message for two carriers in one run, with their combined change", () => {
    const { messages } = build(model, {
      messages: [
        userMessage("turn 1", { toolChange: { added: ["runOn"], removed: [] } }),
        userMessage("turn 2", { toolChange: { added: ["listIssues"], removed: ["runOn"] } }),
      ],
      tools: [read, listIssues],
      hiddenTools: [runOn, listIssues],
    });
    expect(switchMessages(messages)).toHaveLength(1);
    expect(messages.at(-1).content).toEqual([
      { type: "tool_addition", tool: { type: "tool_reference", name: "listIssues" } },
    ]);
  });

  it("leaves out a name the request does not declare", () => {
    const { messages } = build(model, {
      messages: [userMessage("go", { toolChange: { added: ["runOn", "gone"], removed: [] } })],
      tools: [read, runOn],
      hiddenTools: [runOn],
    });
    expect(messages[1].content).toEqual([
      { type: "tool_addition", tool: { type: "tool_reference", name: "runOn" } },
    ]);
  });

  it("asks for the beta header only when it hides tools", () => {
    const hidden = build(model, {
      messages: [userMessage("hi")],
      tools: [read],
      hiddenTools: [runOn],
    });
    expect(hidden.betas).toEqual([TOOL_SWITCH_BETA]);
    const plain = build(model, { messages: [userMessage("hi")], tools: [read] });
    expect(plain.betas).toEqual([]);
  });

  it("is plain when every offered tool is in the catalog", () => {
    const { tools, messages, betas } = build(model, {
      messages: [userMessage("go", { toolChange: { added: ["runOn"], removed: [] } })],
      tools: [runOn],
      hiddenTools: [runOn],
    });
    expect(tools.map((t: any) => [t.name, t.defer_loading ?? false])).toEqual([["runOn", false]]);
    expect(switchMessages(messages)).toHaveLength(0);
    expect(betas).toEqual([]);
  });
});

describe("SmolAnthropic.buildRequest on a model that cannot switch", () => {
  it("builds the same request as with no catalog and no changes", () => {
    const model = "claude-sonnet-5";
    const withCatalog = build(model, {
      messages: [userMessage("go", { toolChange: { added: ["runOn"], removed: [] } })],
      tools: [read, runOn],
      hiddenTools: [runOn, startMachine],
    });
    const today = build(model, { messages: [userMessage("go")], tools: [read, runOn] });
    expect(withCatalog).toEqual(today);
  });
});

describe("SmolAnthropic request options", () => {
  const config = {
    model: "claude-haiku-5-5",
    messages: [userMessage("hi")],
    tools: [read],
    hiddenTools: [runOn],
  };

  function capturingClient(reply: () => any) {
    const client = clientFor("claude-haiku-5-5");
    const calls: { body: any; options: any }[] = [];
    (client as any).client = {
      messages: {
        create: async (body: any, options: any) => {
          calls.push({ body, options });
          return reply();
        },
      },
    };
    return { client, calls };
  }

  it("sends the beta header on a request that hides tools", async () => {
    const { client, calls } = capturingClient(() => anthropicResponse([{ type: "text", text: "ok" }]));
    await (client as any)._textSync(config);
    expect(calls[0].options.headers).toEqual({ "anthropic-beta": TOOL_SWITCH_BETA });
    expect(calls[0].body.tools.map((t: any) => t.name)).toEqual(["read", "runOn"]);
  });

  it("sends no header on a plain request", async () => {
    const { client, calls } = capturingClient(() => anthropicResponse([{ type: "text", text: "ok" }]));
    await (client as any)._textSync({ ...config, hiddenTools: undefined });
    expect(calls[0].options.headers).toBeUndefined();
  });

  it("sends the same request and header on the streaming path", async () => {
    const { client, calls } = capturingClient(() => {
      throw new Error("stop after the request is built");
    });
    await expect(async () => {
      for await (const _chunk of (client as any)._textStream(config)) {
        // nothing to read
      }
    }).rejects.toThrow();
    expect(calls[0].options.headers).toEqual({ "anthropic-beta": TOOL_SWITCH_BETA });
    expect(calls[0].body.tools.map((t: any) => t.name)).toEqual(["read", "runOn"]);
  });
});

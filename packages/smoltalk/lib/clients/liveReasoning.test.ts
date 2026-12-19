// Reasoning arrives as the model writes it, and the chunks add up to the text
// on the finished reply.

import { afterEach, describe, expect, it, vi } from "vitest";
import { textStream } from "../functions.js";
import { userMessage } from "../classes/message/index.js";
import type { SmolConfig, StreamChunk } from "../types.js";
import { WIRES, streamingFetch } from "./wireFakes.js";

afterEach(() => vi.unstubAllGlobals());

const configOf = (name: string) => WIRES.find((wire) => wire.name === name)!.config;
const sse = (events: any[]) =>
  events.map((event) => `event: ${event.type ?? "message"}\ndata: ${JSON.stringify(event)}\n\n`).join("");

async function read(config: Partial<SmolConfig>, events: any[]): Promise<StreamChunk[]> {
  vi.stubGlobal("fetch", streamingFetch(sse(events), "finished"));
  const chunks: StreamChunk[] = [];
  for await (const chunk of textStream({ ...config, messages: [userMessage("hi")] } as SmolConfig)) {
    chunks.push(chunk);
  }
  return chunks;
}

const thinkingOf = (chunks: StreamChunk[]) => chunks.filter((chunk) => chunk.type === "thinking");
const reasoningOf = (chunks: StreamChunk[]) => {
  const done = chunks.at(-1);
  return done?.type === "done" ? done.result.reasoning : undefined;
};

describe("live reasoning", () => {
  it("openai-responses: summary pieces, with a blank line between parts", async () => {
    const delta = (summary_index: number, text: string) => ({
      type: "response.reasoning_summary_text.delta", output_index: 0, summary_index, delta: text,
    });
    const item = {
      type: "reasoning",
      summary: [{ type: "summary_text", text: "First." }, { type: "summary_text", text: "Second." }],
    };
    const chunks = await read(configOf("openai-responses"), [
      delta(0, "Fir"),
      delta(0, "st."),
      delta(1, "Second."),
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { status: "completed", output: [] } },
    ]);
    expect(thinkingOf(chunks)).toHaveLength(3);
    expect(thinkingOf(chunks).map((chunk) => chunk.text).join("")).toBe("First.\n\nSecond.");
    expect(reasoningOf(chunks)).toBe("First.\n\nSecond.");
  });

  it("anthropic: pieces as they come, then the signature", async () => {
    const delta = (body: object) => ({ type: "content_block_delta", index: 0, delta: body });
    const chunks = await read(configOf("anthropic"), [
      { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      delta({ type: "thinking_delta", thinking: "Let me " }),
      delta({ type: "thinking_delta", thinking: "see." }),
      delta({ type: "signature_delta", signature: "S" }),
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    ]);
    expect(thinkingOf(chunks)).toEqual([
      { type: "thinking", text: "Let me " },
      { type: "thinking", text: "see." },
      { type: "thinking", text: "", signature: "S" },
    ]);
    expect(chunks.at(-1)).toMatchObject({
      result: { reasoning: "Let me see.", thinkingBlocks: [{ text: "Let me see.", signature: "S" }] },
    });
  });

  it("openrouter: pieces of the reasoning field", async () => {
    const chunk = (delta: object, finish_reason: string | null = null) => ({ choices: [{ delta, finish_reason }] });
    const chunks = await read({ provider: "openrouter", model: "z-ai/glm-5", apiKey: { openRouter: "k" } }, [
      chunk({ reasoning: "Hm" }),
      chunk({ reasoning: "m." }),
      chunk({ content: "Hi" }, "stop"),
    ]);
    expect(thinkingOf(chunks).map((one) => one.text)).toEqual(["Hm", "m."]);
    expect(reasoningOf(chunks)).toBe("Hmm.");
  });
});

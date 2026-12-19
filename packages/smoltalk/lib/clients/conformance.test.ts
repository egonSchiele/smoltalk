// The same cases against every client. A rule about how a reply is read
// belongs here, so that fixing it for one provider fixes it for all.

import { afterEach, describe, expect, it, vi } from "vitest";
import { textStream } from "../functions.js";
import { userMessage } from "../classes/message/index.js";
import { SmolError, SmolTimeoutError } from "../smolError.js";
import type { PromptResult, SmolConfig, StreamChunk } from "../types.js";
import { BROKEN_CONNECTION, PROVIDER_ERROR, WIRES, streamingFetch, type ReplyStep, type StreamEnd, type Wire } from "./wireFakes.js";

afterEach(() => vi.unstubAllGlobals());

async function readReply(
  wire: Wire,
  steps: ReplyStep[],
  end: StreamEnd,
  extra: Partial<SmolConfig> = {},
): Promise<{ chunks: StreamChunk[]; error: unknown }> {
  vi.stubGlobal("fetch", streamingFetch(wire.streamBody(steps, end), end));
  const chunks: StreamChunk[] = [];
  try {
    for await (const chunk of textStream({ ...wire.config, messages: [userMessage("hi")], ...extra })) {
      chunks.push(chunk);
    }
  } catch (error) {
    return { chunks, error };
  }
  return { chunks, error: undefined };
}

function resultOf(chunks: StreamChunk[]): PromptResult | undefined {
  const done = chunks.find((chunk) => chunk.type === "done");
  return done?.type === "done" ? done.result : undefined;
}

describe.each(WIRES)("$name streams", (wire) => {
  it("returns a finished reply", async () => {
    const { chunks, error } = await readReply(wire, [{ text: "Hel" }, { text: "lo" }], "finished");
    expect(error).toBeUndefined();
    expect(resultOf(chunks)).toMatchObject({ output: "Hello", usage: { inputTokens: 10, outputTokens: 5 } });
  });

  it("reports usage for a reply that ends at the token limit", async () => {
    const { chunks } = await readReply(wire, [{ text: "Half" }], "limit");
    expect(resultOf(chunks)).toMatchObject({
      output: "Half",
      stopReason: "length",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(resultOf(chunks)?.usage?.reasoningTokens).toBe(wire.countsReasoning ? 2 : undefined);
  });

  it("raises a dropped connection instead of returning half a reply", async () => {
    const { chunks, error } = await readReply(wire, [{ text: "Half an ans" }], "dropped");
    expect(resultOf(chunks)).toBeUndefined();
    expect(error).toBeInstanceOf(SmolError);
    // Agency retries a transport drop it finds by this wording.
    expect((error as Error).message).toContain("stream ended");
  });

  it("raises a connection that breaks in words a caller can sort it by", async () => {
    const { chunks, error } = await readReply(wire, [{ text: "Half an ans" }], "broken");
    expect(resultOf(chunks)).toBeUndefined();
    expect(error).toBeInstanceOf(SmolError);
    // Agency retries a drop it finds by either wording. An SDK that wraps
    // the transport's error ("Connection error.") would hide both.
    expect((error as Error).message).toMatch(new RegExp(`${BROKEN_CONNECTION}|stream ended`));
  });

  it("reports an abort as an abort", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    const { chunks, error } = await readReply(wire, [{ text: "Half an ans" }], "open", { abortSignal: abort.signal });
    expect(error).toBeUndefined();
    expect(resultOf(chunks)).toBeUndefined();
    expect(chunks.at(-1)).toEqual({ type: "timeout", error: "Request was aborted" });
  });

  it("raises a reply that passes timeoutMs as a timeout, not as an abort", async () => {
    const { chunks, error } = await readReply(wire, [{ text: "Half" }], "open", { timeoutMs: 20 });
    expect(resultOf(chunks)).toBeUndefined();
    expect(error).toBeInstanceOf(SmolTimeoutError);
    expect((error as Error).message).toBe("Request timed out after 20ms.");
  });

  it("still reports the caller's abort when there is a timeout too", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    const config = { abortSignal: abort.signal, timeoutMs: 5000 };
    const { chunks, error } = await readReply(wire, [{ text: "Half" }], "open", config);
    expect(error).toBeUndefined();
    expect(chunks.at(-1)).toMatchObject({ type: "timeout" });
  });

  it("keeps a whole reply when the abort comes after its end", async () => {
    const abort = new AbortController();
    vi.stubGlobal("fetch", streamingFetch(wire.streamBody([{ text: "Hello" }], "finished"), "finished"));
    const chunks: StreamChunk[] = [];
    const config = { ...wire.config, messages: [userMessage("hi")], abortSignal: abort.signal };
    for await (const chunk of textStream(config)) {
      chunks.push(chunk);
      if (chunk.type === "done") abort.abort();
    }
    expect(resultOf(chunks)?.output).toBe("Hello");
  });

  it("raises an error the provider sends partway through as a SmolError", async () => {
    const { chunks, error } = await readReply(wire, [{ text: "Half" }], "error");
    expect(resultOf(chunks)).toBeUndefined();
    expect(error).toBeInstanceOf(SmolError);
    expect((error as Error).message).toContain(PROVIDER_ERROR);
  });

  it("keeps two calls to one tool apart", async () => {
    const { chunks } = await readReply(
      wire,
      [
        { tool: "read", args: '{"path":"a"}' },
        { tool: "read", args: '{"path":"b"}' },
      ],
      "finished",
    );
    const paths = resultOf(chunks)?.toolCalls.map((call) => call.arguments.path);
    expect(paths).toEqual(["a", "b"]);
    expect(chunks.filter((chunk) => chunk.type === "tool_call")).toHaveLength(2);
  });
});

describe.each(WIRES.filter((wire) => wire.argumentsAreText))("$name tool arguments", (wire) => {
  const callWith = async (args: string) => {
    const { chunks } = await readReply(wire, [{ tool: "list", args }], "finished");
    return resultOf(chunks)!.toolCalls[0];
  };

  it("reads no text as no arguments", async () => {
    const call = await callWith("");
    expect(call.arguments).toEqual({});
    expect(call.invalidArguments).toBeUndefined();
  });

  it("marks arguments that were cut short", async () => {
    const call = await callWith('{"path":"/tmp/x","recur');
    expect(call.arguments).toEqual({});
    expect(call.invalidArguments).toBe('{"path":"/tmp/x","recur');
  });
});

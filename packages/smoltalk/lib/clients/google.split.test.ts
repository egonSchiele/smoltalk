// A Gemini call with tools and a response format, which takes two requests,
// and what a streamed reply says about its web searches.

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { textStream, textSync } from "../functions.js";
import { userMessage } from "../classes/message/index.js";
import { WIRES, jsonFetch, streamingFetch } from "./wireFakes.js";

afterEach(() => vi.unstubAllGlobals());

const base = {
  ...WIRES.find((wire) => wire.name === "google")!.config,
  messages: [userMessage("What is the capital of France?")],
};
const grounding = {
  webSearchQueries: ["capital of France"],
  groundingChunks: [{ web: { uri: "https://example.test", title: "Paris" } }],
};
const reply = (text: string, extra: object = {}) => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", ...extra }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
});

describe("Gemini with tools and a response format", () => {
  const ask = async () => {
    const { fetch, requests } = jsonFetch((number) => ({
      body: number === 1 ? reply("It is Paris.", { groundingMetadata: grounding }) : reply('{"city":"Paris"}'),
    }));
    vi.stubGlobal("fetch", fetch);
    const result = await textSync({
      ...base,
      tools: [{ name: "lookup", schema: z.object({ q: z.string() }) }],
      hostedTools: ["web_search"],
      responseFormat: z.object({ city: z.string() }),
    });
    return { requests, result };
  };

  it("gives the second request the first one's answer, and no tools", async () => {
    const { requests } = await ask();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1].contents)).toContain("It is Paris.");
    expect(JSON.stringify(requests[1].contents)).toContain("capital of France");
    expect(requests[1]).not.toHaveProperty("tools");
    expect(requests[1].generationConfig.responseMimeType).toBe("application/json");
  });

  it("keeps the first request's searches and counts both requests", async () => {
    const { result } = await ask();
    expect(result).toMatchObject({
      success: true,
      value: {
        output: '{"city":"Paris"}',
        usage: { inputTokens: 20, outputTokens: 10 },
        hostedToolResults: [{ queries: ["capital of France"] }],
      },
    });
  });
});

it("a streamed reply reports its searches and their cost", async () => {
  const body = `data: ${JSON.stringify(reply("Paris", { groundingMetadata: grounding }))}\n\n`;
  vi.stubGlobal("fetch", streamingFetch(body, "finished"));
  const chunks = [];
  for await (const chunk of textStream({ ...base, hostedTools: ["web_search"] })) {
    chunks.push(chunk);
  }
  const done = chunks.at(-1);
  expect(done).toMatchObject({ result: { hostedToolResults: [{ queries: ["capital of France"] }] } });
  expect(done?.type === "done" && done.result.cost?.hostedToolsCost).toBeGreaterThan(0);
});

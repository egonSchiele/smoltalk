/**
 * Real-API check that a model turn whose function calls carry no thought
 * signature still goes back to Gemini. Without the placeholder
 * `toGoogleMessage` adds, each of these models answers 400 "Function call is
 * missing a thought_signature in functionCall parts" (measured 2026-12-10).
 *
 * Checks only that the call succeeds: a 400 rejects, and the model may call
 * the tool again instead of answering in text.
 *
 * Runs only with GEMINI_API_KEY set, via `pnpm test:live`.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { text } from "../functions.js";
import { ToolCall } from "../classes/ToolCall.js";
import { AssistantMessage, toolMessage, userMessage } from "../classes/message/index.js";

const haveKey = Boolean(process.env.GEMINI_API_KEY);
const TIMEOUT = 60_000;

const getWeatherTool = {
  name: "getWeather",
  description: "The current weather in a city.",
  schema: z.object({ city: z.string() }),
};

/** The question, a turn with two unsigned calls, and their results. */
function unsignedToolLoop(ids: [string, string]) {
  return [
    userMessage("What's the weather in Paris and in Rome?"),
    new AssistantMessage("I'll check both cities.", {
      toolCalls: [
        new ToolCall(ids[0], "getWeather", { city: "Paris" }),
        new ToolCall(ids[1], "getWeather", { city: "Rome" }),
      ],
    }),
    toolMessage("18C, sunny", { tool_call_id: ids[0], name: "getWeather" }),
    toolMessage("22C, cloudy", { tool_call_id: ids[1], name: "getWeather" }),
  ];
}

// Ids shaped like the ones gemini-4-hydrogen sent in production.
const productionIds: [string, string] = ["call_14133138282172410008", "call_14133138282172408537"];
// Gemini 3 preview models send no ids.
const noIds: [string, string] = ["", ""];

const cases: { model: string; ids: [string, string] }[] = [
  { model: "gemini-4-hydrogen", ids: productionIds },
  { model: "gemini-3-flash-preview", ids: noIds },
  { model: "gemini-2.5-flash", ids: productionIds },
];

describe.runIf(haveKey)("Gemini: a function call with no thought signature - real API", () => {
  for (const { model, ids } of cases) {
    it(`${model} accepts an unsigned tool loop`, { timeout: TIMEOUT }, async () => {
      const result = await text({ model, messages: unsignedToolLoop(ids), tools: [getWeatherTool] });
      expect(result.success).toBe(true);
    });
  }
});

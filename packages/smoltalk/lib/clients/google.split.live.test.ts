import { describe, expect, it } from "vitest";
import { z } from "zod";
import { env } from "#platform";
import { textSync } from "../functions.js";
import { assistantMessage, toolMessage, userMessage } from "../classes/message/index.js";
import { ToolCall } from "../classes/ToolCall.js";

// The second request has no tools but still holds the round's tool call and
// result, which Gemini has to accept.
describe.runIf(Boolean(env("GEMINI_API_KEY")))("Gemini tools plus a format - real API", () => {
  it("answers in the schema from a tool's result", { timeout: 60_000 }, async () => {
    const result = await textSync({
      model: "gemini-4-hydrogen",
      messages: [
        userMessage("What is the code word? Use the tool, then tell me."),
        assistantMessage(null, { toolCalls: [new ToolCall("c1", "code_word", {})] }),
        toolMessage("The code word is heliotrope.", { tool_call_id: "c1", name: "code_word" }),
      ],
      tools: [{ name: "code_word", description: "Returns the code word.", schema: z.object({}) }],
      responseFormat: z.object({ codeWord: z.string() }),
      responseFormatOptions: { strict: true },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.value.output as any).codeWord.toLowerCase()).toContain("heliotrope");
    }
  });
});

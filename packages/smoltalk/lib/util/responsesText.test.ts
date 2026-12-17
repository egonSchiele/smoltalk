import { describe, expect, it } from "vitest";
import { messageItem, RESPONSES_TEXT_CASES } from "./responsesTextFixtures.js";
import { isCommentary, responsesText } from "./responsesText.js";

describe("responsesText", () => {
  it.each(RESPONSES_TEXT_CASES)("$name", ({ messages, expected }) => {
    expect(responsesText(messages)).toEqual(expected);
  });

  it("reads nothing from items that are not messages", () => {
    const output = [{ type: "reasoning" }, messageItem("Hi."), { type: "function_call" }];
    expect(responsesText(output)).toEqual({ output: "Hi." });
  });
});

describe("isCommentary", () => {
  it("is true only for a message labeled commentary", () => {
    expect(isCommentary(messageItem("a", { phase: "commentary" }))).toBe(true);
    expect(isCommentary(messageItem("a", { phase: "final_answer" }))).toBe(false);
    expect(isCommentary(messageItem("a"))).toBe(false);
  });
});

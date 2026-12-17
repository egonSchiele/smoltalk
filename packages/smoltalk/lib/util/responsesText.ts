// What an OpenAI Responses reply says. The model can write several messages
// in one reply: progress notes ("I'm checking the docs.") between its web
// searches, and then its answer. OpenAI labels each with a `phase`.

import {
  responsesOutputLogprobs,
  type ResponsesOutputItem,
  type ResponsesOutputPart,
} from "../clients/logprobs.js";
import type { TokenLogprob } from "../types.js";
import { joinReasoningTexts } from "./reasoning.js";

/** The text fields of a `PromptResult`. */
export type ResponsesText = {
  output: string | null;
  commentary?: string[];
  logprobs?: TokenLogprob[];
};

/** Whether a message is a progress note. The only code that reads `phase`.
 *  A message with no phase is part of the answer. */
export function isCommentary(item: ResponsesOutputItem): boolean {
  return item.phase === "commentary";
}

function textOf(item: ResponsesOutputItem): string {
  const parts = (item.content ?? []).filter((part) => part.type === "output_text");
  return parts.map((part) => part.text ?? "").join("");
}

/** The answer, and the notes apart from it. A reply of only notes has them
 *  as its output: that is what a note beside a tool call is, for every
 *  provider. */
export function responsesText(output: ResponsesOutputItem[]): ResponsesText {
  const messages = output.filter((item) => item.type === "message" && textOf(item) !== "");
  const notes = messages.filter(isCommentary);
  const answer = messages.filter((item) => !isCommentary(item));
  if (answer.length === 0) {
    return {
      output: joinReasoningTexts(notes.map(textOf)) || null,
      logprobs: responsesOutputLogprobs(notes),
    };
  }
  return {
    output: answer.map(textOf).join(""),
    commentary: notes.length > 0 ? notes.map(textOf) : undefined,
    logprobs: responsesOutputLogprobs(answer),
  };
}

/** A message that has no text yet. */
export function emptyMessage(phase?: string | null): ResponsesOutputItem {
  return { type: "message", phase, content: [] };
}

/** `message`'s part at `index`, for a stream to write into. It is added
 *  when the message has none there. */
export function partAt(message: ResponsesOutputItem, index: number = 0): ResponsesOutputPart {
  const content = (message.content ??= []);
  while (content.length <= index) {
    content.push({ type: "output_text", text: "", logprobs: [] });
  }
  return content[index];
}

/** A finished message, with the token scores it came without taken from
 *  the same message as it was streamed: OpenAI always sends them with the
 *  text's own event, and may leave them off the finished message. */
export function withStreamedScores(
  finished: ResponsesOutputItem,
  streamed: ResponsesOutputItem,
): ResponsesOutputItem {
  const content = finished.content?.map((part, index) => {
    if (part.logprobs !== undefined && part.logprobs.length > 0) {
      return part;
    }
    return { ...part, logprobs: streamed.content?.[index]?.logprobs };
  });
  return { ...finished, content };
}

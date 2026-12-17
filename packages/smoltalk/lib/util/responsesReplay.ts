// Sends back an OpenAI Responses reply that searched the web. OpenAI runs
// the search inside the reply, so the message made from the reply's text and
// tool calls does not show it: the model reads "I'll check the docs" with no
// sign that it did, and searches again. Such a reply keeps its whole
// `output` in its record.

import type { ResponseInputItem } from "openai/resources/responses/responses.js";
import type { ToolCall } from "../classes/ToolCall.js";
import type { ResponsesOutputItem } from "../clients/logprobs.js";
import type { MessagePhase, ReasoningRecord } from "../types.js";
import type { ReplayTarget } from "./reasoning.js";
import { isCommentary, responsesText } from "./responsesText.js";

type OutputItem = ResponsesOutputItem & Record<string, unknown>;

export function searchedTheWeb(output: OutputItem[]): boolean {
  return output.some((item) => item.type === "web_search_call");
}

/** The record that keeps a copy of a reply's `output`. Token scores are left
 *  out: the API does not read them, and the message keeps its own. */
export function responsesOutputRecord(output: OutputItem[], target: ReplayTarget): ReasoningRecord {
  const copy = structuredClone(output);
  for (const part of copy.flatMap((item) => item.content ?? [])) {
    delete part.logprobs;
  }
  return {
    provider: target.provider,
    model: target.model,
    text: "",
    format: "responsesOutput",
    responsesOutput: copy,
  };
}

/** An assistant message as it is now. A caller can change its text, or
 *  remove a tool call, after the reply. */
export type CurrentMessage = {
  text: string;
  phase: MessagePhase | undefined;
  toolCalls: ToolCall[];
};

/** The messages of `output` whose text became the message's text: the
 *  answer, or the notes when there is no answer. */
function shownMessages(output: OutputItem[]): OutputItem[] {
  const messages = output.filter((item) => item.type === "message");
  const { commentary, phase } = responsesText(output);
  if (commentary === undefined && phase === "commentary") {
    return messages;
  }
  return messages.filter((item) => !isCommentary(item));
}

/** The items to send back for a reply that kept its `output`, in order.
 *  `withReasoning` is false when the request goes to another model, which
 *  cannot read the reasoning.
 *
 *  No item has its id. OpenAI ties ids together: a message sent with its id
 *  and without the reasoning before it is refused. */
export function replayResponsesOutput(
  output: OutputItem[],
  message: CurrentMessage,
  withReasoning: boolean,
): ResponseInputItem[] {
  // Trimmed, because agency-lang rebuilds a message from its trimmed text
  // when it removes a handoff's call.
  const textChanged = (responsesText(output).output ?? "").trim() !== message.text.trim();
  const shown = textChanged ? shownMessages(output) : [];
  const changedText = { type: "message", role: "assistant", content: message.text, phase: message.phase };
  const keptCallIds = output.filter((item) => item.type === "function_call").map((item) => item.call_id);
  const addedCalls = message.toolCalls.filter((toolCall) => !keptCallIds.includes(toolCall.id));

  /** What to send for an item, or undefined to leave it out. */
  function sentFor(item: OutputItem): object | undefined {
    if (item.type === "web_search_call") {
      return item;
    }
    if (item.type === "function_call") {
      const toolCall = message.toolCalls.find((current) => current.id === item.call_id);
      return toolCall?.toOpenAIResponseInputItem();
    }
    // Any other kind of item is left out, and so is an empty message.
    if (item.type !== "message" || !item.content?.length) {
      return undefined;
    }
    if (!shown.includes(item)) {
      return item;
    }
    // Changed text takes the place of the last message it was made from.
    const isLast = item === shown[shown.length - 1];
    return isLast && message.text !== "" ? changedText : undefined;
  }

  // From the end, because reasoning goes back only with the item it led to.
  const sent: object[] = [];
  let nextIsSent = false;
  for (const item of [...output].reverse()) {
    if (item.type === "reasoning") {
      const readable = withReasoning && typeof item.encrypted_content === "string";
      if (readable && nextIsSent) {
        sent.unshift(item);
      }
      continue;
    }
    const replacement = sentFor(item);
    nextIsSent = replacement !== undefined;
    if (replacement !== undefined) {
      sent.unshift(replacement);
    }
  }
  if (textChanged && shown.length === 0) {
    sent.unshift(changedText);
  }
  sent.push(...addedCalls.map((toolCall) => toolCall.toOpenAIResponseInputItem()));
  return sent.map(({ id: _id, ...item }: any) => item as ResponseInputItem);
}

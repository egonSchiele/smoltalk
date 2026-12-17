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
import { isCommentary, responsesText, textOf } from "./responsesText.js";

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

/** An assistant message as it is now. A caller can change its text or its
 *  notes, or remove a tool call, after the reply. */
export type CurrentMessage = {
  text: string;
  commentary: string[];
  phase: MessagePhase | undefined;
  toolCalls: ToolCall[];
};

/** The messages of `output` whose text became the message's text: the
 *  answer, or the notes when there is no answer. One with no content is
 *  never sent, so it is not one of them. */
function shownMessages(output: OutputItem[]): OutputItem[] {
  const messages = output.filter((item) => item.type === "message" && item.content?.length);
  const { commentary, phase } = responsesText(output);
  if (commentary === undefined && phase === "commentary") {
    return messages;
  }
  return messages.filter((item) => !isCommentary(item));
}

/** The messages of `output` that became the message's `commentary`, in the
 *  same order. None when the notes became its text. */
function noteMessages(output: OutputItem[]): OutputItem[] {
  if (responsesText(output).commentary === undefined) {
    return [];
  }
  return output.filter((item) => item.type === "message" && isCommentary(item) && textOf(item) !== "");
}

/** A message with text the caller wrote, in place of one the model wrote. */
function changedMessage(content: string, phase: MessagePhase | undefined): OutputItem {
  return { type: "message", role: "assistant", content, phase } as unknown as OutputItem;
}

/** The notes as the message has them now: for each note of the reply, the
 *  item to send, or undefined for one the caller removed. `added` are notes
 *  the reply did not have. With as many notes as the reply had, each takes
 *  the place of the one at its position. With more or fewer, they are
 *  matched by their text. */
function currentNotes(
  replied: OutputItem[],
  notes: string[],
): { sent: (OutputItem | undefined)[]; added: OutputItem[] } {
  if (notes.length === replied.length) {
    const sent = replied.map((item, position) =>
      textOf(item) === notes[position] ? item : changedMessage(notes[position], "commentary"),
    );
    return { sent, added: [] };
  }
  const repliedTexts = replied.map(textOf);
  const added = notes.filter((note) => !repliedTexts.includes(note));
  return {
    sent: replied.map((item) => (notes.includes(textOf(item)) ? item : undefined)),
    added: added.map((note) => changedMessage(note, "commentary")),
  };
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
  const changedText = changedMessage(message.text, message.phase);
  const repliedNotes = noteMessages(output);
  const notes = currentNotes(repliedNotes, message.commentary);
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
    if (repliedNotes.includes(item)) {
      return notes.sent[repliedNotes.indexOf(item)];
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
    // Text for a reply that had none goes after the searches, which came first.
    const lastSearch = sent.findLastIndex((item) => (item as OutputItem).type === "web_search_call");
    sent.splice(lastSearch + 1, 0, changedText);
  }
  sent.unshift(...notes.added);
  sent.push(...addedCalls.map((toolCall) => toolCall.toOpenAIResponseInputItem()));
  return sent.map(({ id: _id, ...item }: any) => item as ResponseInputItem);
}

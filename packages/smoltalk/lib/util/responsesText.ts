// What an OpenAI Responses reply says. The model can write several messages
// in one reply: progress notes ("I'm checking the docs.") between its web
// searches, and then its answer. OpenAI labels each with a `phase`.

import {
  responsesOutputLogprobs,
  type OpenAILogprob,
  type ResponsesOutputItem,
  type ResponsesOutputPart,
} from "../clients/logprobs.js";
import { MessagePhaseSchema, type MessagePhase, type StreamChunk, type TokenLogprob } from "../types.js";

/** The text fields of a `PromptResult`. */
export type ResponsesText = {
  output: string | null;
  commentary?: string[];
  phase?: MessagePhase;
  logprobs?: TokenLogprob[];
  /** The model refused, and `output` says so in its words. */
  refused?: boolean;
};

/** OpenAI's label on a message. The only code that reads `phase`. Undefined
 *  with no label, and with one smoltalk does not know. */
function phaseOf(item: ResponsesOutputItem): MessagePhase | undefined {
  return MessagePhaseSchema.safeParse(item.phase).data;
}

/** Whether a message is a progress note. One with no label is part of the
 *  answer. */
export function isCommentary(item: ResponsesOutputItem): boolean {
  return phaseOf(item) === "commentary";
}

/** A message's text. A refusal is text too: it is what the model said. */
export function textOf(item: ResponsesOutputItem): string {
  const texts = (item.content ?? []).map((part) => (part.type === "refusal" ? part.refusal : part.text));
  return texts.map((text) => text ?? "").join("");
}

function isRefusal(item: ResponsesOutputItem): boolean {
  return (item.content ?? []).some((part) => part.type === "refusal");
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
      output: notes.map(textOf).join("\n\n") || null,
      phase: notes.length > 0 ? "commentary" : undefined,
      logprobs: responsesOutputLogprobs(notes),
    };
  }
  return {
    output: answer.map(textOf).join(""),
    commentary: notes.length > 0 ? notes.map(textOf) : undefined,
    phase: phaseOf(answer[answer.length - 1]),
    logprobs: responsesOutputLogprobs(answer),
    ...(answer.some(isRefusal) && { refused: true }),
  };
}

/** Where a stream event's text belongs. OpenAI always sends both. An event
 *  from a server that sends neither belongs to the first part of the first
 *  message. */
type Position = { output_index?: number | null; content_index?: number | null };

/** The messages of a reply as a stream writes them. */
export type StreamedMessages = {
  /** A message has started: its label, if it has one yet. */
  start: (event: Position & { item: ResponsesOutputItem }) => void;
  /** Adds a piece of text, and gives the chunk to send for it. */
  addText: (event: Position & { delta: string }) => StreamChunk;
  /** Adds a piece of a refusal, and gives the chunk to send for it. */
  addRefusal: (event: Position & { delta: string }) => StreamChunk;
  addScores: (event: Position & { logprobs?: OpenAILogprob[] }) => void;
  /** A message is finished: its label, if it has one now. Gives the
   *  finished copy, with what it lacks taken from the stream. */
  finish: (event: Position & { item: ResponsesOutputItem }) => ResponsesOutputItem;
  /** Every message so far, in order, unfinished ones too. */
  all: () => ResponsesOutputItem[];
};

/** Collects a reply's messages from its stream events. A message is what
 *  was streamed, since that is what a listener was sent: the finished copy
 *  adds its label, and its text only when none was streamed. */
export function streamedMessages(): StreamedMessages {
  // By `output_index`, which puts them in the reply's order.
  const messages: Record<number, ResponsesOutputItem> = {};

  function messageAt({ output_index }: Position): ResponsesOutputItem {
    return (messages[output_index ?? 0] ??= { type: "message", content: [] });
  }

  function partAt(event: Position): ResponsesOutputPart {
    const content = (messageAt(event).content ??= []);
    return (content[event.content_index ?? 0] ??= { type: "output_text" });
  }

  return {
    start: (event) => {
      messageAt(event).phase = event.item.phase;
    },
    addText: (event) => {
      const part = partAt(event);
      part.text = (part.text ?? "") + event.delta;
      const type = isCommentary(messageAt(event)) ? "commentary" : "text";
      return { type, text: event.delta };
    },
    addRefusal: (event) => {
      const part = partAt(event);
      part.type = "refusal";
      part.refusal = (part.refusal ?? "") + event.delta;
      return { type: "text", text: event.delta };
    },
    addScores: (event) => {
      partAt(event).logprobs = event.logprobs;
    },
    finish: (event) => {
      const message = messageAt(event);
      message.phase = event.item.phase ?? message.phase;
      if (textOf(message) === "") {
        message.content = event.item.content;
      }
      const content = textOf(event.item) === "" ? message.content : event.item.content;
      return { ...event.item, phase: message.phase, content };
    },
    all: () => Object.values(messages),
  };
}

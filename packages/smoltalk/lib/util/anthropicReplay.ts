import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages.js";
import type { ReasoningRecord } from "../types.js";
import type { ToolCall } from "../classes/ToolCall.js";
import type { ReplayTarget } from "./reasoning.js";

/** The block types `AssistantMessage.toAnthropicMessage` can rebuild a
 *  reply from, as thinking first, then text, then tool calls. */
const REBUILT_TYPES = ["thinking", "text", "tool_use"];

/** True when the API would refuse the rebuilt form of a reply with
 *  `content`. The API checks that the thinking in the latest assistant
 *  message comes back as it went out, so a reply needs its content kept
 *  when it has redacted thinking, or thinking together with a block the
 *  rebuild drops (a hosted web search) or with thinking after another
 *  block. A reply with no thinking is never refused. */
export function rebuildLosesOrder(content: { type: string }[]): boolean {
  if (content.some((block) => block.type === "redacted_thinking")) return true;
  if (!content.some((block) => block.type === "thinking")) return false;
  let seenOther = false;
  for (const block of content) {
    if (block.type === "thinking") {
      if (seenOther) return true;
    } else {
      seenOther = true;
      if (!REBUILT_TYPES.includes(block.type)) return true;
    }
  }
  return false;
}

/** The record that keeps a copy of a reply's `content` to send back, when
 *  the rebuild would get it wrong. None without a target: a client with no
 *  provider cannot say where the record came from. */
export function anthropicContentRecord(
  content: { type: string }[],
  target: ReplayTarget | undefined,
): ReasoningRecord | undefined {
  if (target === undefined || !rebuildLosesOrder(content)) return undefined;
  return {
    provider: target.provider,
    model: target.model,
    text: "",
    format: "anthropicContent",
    anthropicContent: structuredClone(content),
  };
}

/** The kept list to send for a message, or why the message must be
 *  rebuilt instead. */
export type AnthropicReplay = { blocks: ContentBlockParam[] } | { fallback: string };

/** A fresh copy of the reply `record` kept, to send back to `target` for a
 *  message that now has `toolCalls` and `text`. It goes to any model of the
 *  record's provider, and whether or not records are replayed, as thinking
 *  blocks do: the API requires the thinking in it. A `tool_use` the message
 *  no longer has (a handoff call agency-lang removed) is left out, and each
 *  one kept takes its input from the message's tool call. `text` is the
 *  message's text as the rebuild joins it, not `content`, which
 *  JSON-encodes a list of parts. */
export function replayAnthropicContent({
  record,
  target,
  toolCalls,
  text,
}: {
  record: ReasoningRecord;
  target: ReplayTarget | undefined;
  toolCalls: ToolCall[];
  text: string;
}): AnthropicReplay {
  const kept = record.anthropicContent as any[] | undefined;
  if (record.format !== "anthropicContent" || kept === undefined) {
    return { fallback: "the record keeps no content" };
  }
  if (target === undefined || target.provider !== record.provider) {
    return { fallback: `the request goes to another provider than ${record.provider}` };
  }
  const keptIds = kept.filter((block) => block.type === "tool_use").map((block) => block.id);
  if (toolCalls.some((toolCall) => !keptIds.includes(toolCall.id))) {
    return { fallback: "the message has a tool call the reply did not make" };
  }
  const keptText = kept
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  if (keptText !== text) {
    return { fallback: "the message's text was changed after the reply" };
  }
  const blocks = structuredClone(kept).flatMap((block) => {
    if (block.type !== "tool_use") return [block];
    const toolCall = toolCalls.find((call) => call.id === block.id);
    return toolCall === undefined ? [] : [{ ...block, input: toolCall.arguments }];
  });
  // The kept blocks are response blocks; the API takes them back as they are.
  return { blocks: blocks as ContentBlockParam[] };
}

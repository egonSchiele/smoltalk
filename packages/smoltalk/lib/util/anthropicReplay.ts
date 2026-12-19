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
  // Trimmed, because agency-lang rebuilds a message from its trimmed text
  // when it removes a handoff's call.
  if (keptText.trim() !== text.trim()) {
    return { fallback: "the message's text was changed after the reply" };
  }
  const answered = kept.map((block) => block.tool_use_id);
  const stoppedForTool = kept.some((block) => block.type === "tool_use");
  const blocks = structuredClone(kept).flatMap((block) => {
    // Claude can start a search in the same breath as a tool call. The reply
    // then stops for the tool, and the search never gets its result. The API
    // refuses such a block once the turn has moved on, and accepts the reply
    // without it (checked 2026-12-18). A reply with no tool call that ends on
    // a search is a paused turn (`pause_turn`), which goes back as it is.
    const unanswered = block.type === "server_tool_use" && !answered.includes(block.id);
    if (unanswered && stoppedForTool) return [];
    if (block.type !== "tool_use") return [block];
    const toolCall = toolCalls.find((call) => call.id === block.id);
    if (toolCall === undefined) return [];
    return [{ ...block, input: toolCall.arguments }];
  });
  // The kept blocks are response blocks; the API takes them back as they are.
  return { blocks: blocks as ContentBlockParam[] };
}

/** One content block of a streamed reply as it fills: the block from its
 *  start event, and the pieces of its `input` JSON so far. */
type StreamedBlock = { block: Record<string, any>; inputJson: string };

/** A streamed reply's content blocks by their index. */
export type StreamedBlocks = Record<number, StreamedBlock>;

/** Add one stream event to `blocks`. A block starts from a copy of its
 *  start event's block; text, thinking, signatures, input JSON and
 *  citations then fill it from its deltas. Blocks that arrive whole, such
 *  as a web search result or redacted thinking, have no deltas. */
export function addStreamEvent(blocks: StreamedBlocks, event: any): void {
  if (event?.type === "content_block_start") {
    blocks[event.index] = { block: structuredClone(event.content_block), inputJson: "" };
    return;
  }
  if (event?.type !== "content_block_delta") return;
  const streamed = blocks[event.index];
  if (streamed === undefined) return;
  const { block } = streamed;
  const delta = event.delta;
  if (delta.type === "text_delta") {
    block.text = (block.text ?? "") + delta.text;
  } else if (delta.type === "thinking_delta") {
    block.thinking = (block.thinking ?? "") + delta.thinking;
  } else if (delta.type === "signature_delta") {
    block.signature = delta.signature;
  } else if (delta.type === "input_json_delta") {
    streamed.inputJson += delta.partial_json;
  } else if (delta.type === "citations_delta") {
    block.citations = [...(block.citations ?? []), delta.citation];
  }
}

/** The blocks of a finished streamed reply, in index order, each `input`
 *  parsed from the JSON that streamed in for it. Undefined when a block's
 *  JSON does not parse: such a block cannot go back as the API sent it,
 *  so the reply keeps nothing and is rebuilt. */
export function finishedBlocks(blocks: StreamedBlocks): { type: string }[] | undefined {
  const finished: Record<string, any>[] = [];
  const indexes = Object.keys(blocks)
    .map(Number)
    .sort((a, b) => a - b);
  for (const index of indexes) {
    const { block, inputJson } = blocks[index];
    if (inputJson === "") {
      finished.push(block);
      continue;
    }
    const input = parseInput(inputJson);
    if (input === undefined) return undefined;
    finished.push({ ...block, input });
  }
  return finished as { type: string }[];
}

/** A block's streamed input, or undefined for JSON that does not parse. */
function parseInput(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

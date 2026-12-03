import type { ReasoningRecord } from "../types.js";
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

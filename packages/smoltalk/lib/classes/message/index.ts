import { UserMessage } from "./UserMessage.js";
import { AssistantMessage } from "./AssistantMessage.js";
import { DeveloperMessage } from "./DeveloperMessage.js";
import { SystemMessage } from "./SystemMessage.js";
import { ToolMessage } from "./ToolMessage.js";
import type { UserMessageJSON } from "./UserMessage.js";
import type { AssistantMessageJSON } from "./AssistantMessage.js";
import type { DeveloperMessageJSON } from "./DeveloperMessage.js";
import type { SystemMessageJSON } from "./SystemMessage.js";
import type { ToolMessageJSON } from "./ToolMessage.js";
import type { MessageMetadata } from "./BaseMessage.js";
import type { ToolChange } from "./toolChange.js";
import {
  CostEstimate,
  TextPart,
  TokenLogprob,
  ThinkingBlock,
  MessagePhase,
  ReasoningRecord,
  TokenUsage,
  UserContentInput,
  ImagePart,
  FilePart,
  AudioPart,
} from "../../types.js";
import type { ImageRef, BlobRef } from "../../util/blobRef.js";

export * from "./AssistantMessage.js";
export * from "./BaseMessage.js";
export * from "./DeveloperMessage.js";
export * from "./SystemMessage.js";
export * from "./ToolMessage.js";
export * from "./UserMessage.js";
export * from "./toolChange.js";

export function messageFromJSON(json: MessageJSON): Message {
  switch (json.role) {
    case "user":
      return UserMessage.fromJSON(json);
    case "assistant":
      return AssistantMessage.fromJSON(json);
    case "developer":
      return DeveloperMessage.fromJSON(json);
    case "system":
      return SystemMessage.fromJSON(json);
    case "tool":
      return ToolMessage.fromJSON(json);
    default:
      throw new Error(`Unknown message role: ${(json as any)?.role}`);
  }
}

export function userMessage(
  content: UserContentInput,
  options: {
    name?: string;
    rawData?: any;
    metadata?: MessageMetadata;
    toolChange?: ToolChange;
  } = {},
) {
  return new UserMessage(content, options);
}

export function textPart(text: string): TextPart {
  return { type: "text", text };
}

export function imagePart(source: ImageRef): ImagePart {
  return { type: "image", source };
}

export function filePart(source: ImageRef, options: { filename?: string } = {}): FilePart {
  if (options.filename === undefined) {
    return { type: "file", source };
  }
  return { type: "file", source, filename: options.filename };
}

export function audioPart(source: BlobRef, options: { filename?: string } = {}): AudioPart {
  const part: AudioPart = { type: "audio", source };
  if (options.filename !== undefined) {
    part.filename = options.filename;
  }
  return part;
}

export function assistantMessage(
  content: string | Array<TextPart> | null,
  options: {
    name?: string;
    audio?: any | null;
    refusal?: string | null;
    toolCalls?: Array<any>;
    thinkingBlocks?: ThinkingBlock[];
    reasoning?: ReasoningRecord;
    commentary?: string[];
    phase?: MessagePhase;
    logprobs?: TokenLogprob[];
    rawData?: any;
    metadata?: MessageMetadata;
    usage?: TokenUsage;
    cost?: CostEstimate;
  } = {},
) {
  return new AssistantMessage(content, options);
}

export function developerMessage(
  content: string | Array<TextPart>,
  options: { name?: string; rawData?: any; metadata?: MessageMetadata } = {},
) {
  return new DeveloperMessage(content, options);
}

export function systemMessage(
  content: string | Array<TextPart>,
  options: { name?: string; rawData?: any; metadata?: MessageMetadata } = {},
) {
  return new SystemMessage(content, options);
}

export function toolMessage(
  content: unknown,
  options: {
    tool_call_id: string;
    rawData?: any;
    name: string;
    metadata?: MessageMetadata;
    toolChange?: ToolChange;
    isError?: boolean;
  },
) {
  return new ToolMessage(content, options);
}

export type Message =
  | ToolMessage
  | UserMessage
  | AssistantMessage
  | DeveloperMessage
  | SystemMessage;

export type MessageJSON =
  | ToolMessageJSON
  | UserMessageJSON
  | AssistantMessageJSON
  | DeveloperMessageJSON
  | SystemMessageJSON;

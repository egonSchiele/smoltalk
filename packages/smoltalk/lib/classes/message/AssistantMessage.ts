import { z } from "zod";
import {
  BaseMessage,
  MessageClass,
  MessageMetadata,
  MessageMetadataSchema,
} from "./BaseMessage.js";
import {
  CostEstimate,
  CostEstimateSchema,
  ReasoningRecord,
  ReasoningRecordSchema,
  TextPart,
  TextPartSchema,
  ThinkingBlock,
  ThinkingBlockSchema,
  MessagePhase,
  MessagePhaseSchema,
  TokenLogprob,
  TokenLogprobSchema,
  TokenUsage,
  TokenUsageSchema,
} from "../../types.js";
import { ChatCompletionMessageParam } from "openai/resources";
import { Content, Part } from "@google/genai";
import { ToolCall, ToolCallJSON, ToolCallJSONSchema } from "../ToolCall.js";
import { Message } from "ollama";
import type { ResponseInputItem } from "openai/resources/responses/responses.js";
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages.js";
import { getLogger } from "../../util/logger.js";
import { replayAnthropicContent } from "../../util/anthropicReplay.js";
import {
  canReplay,
  chatReasoningFields,
  replayableThinkingBlocks,
  type ReplayTarget,
} from "../../util/reasoning.js";
import { replayResponsesOutput } from "../../util/responsesReplay.js";

/** Google's documented stand-in for a missing thought signature. */
const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

export const AssistantMessageJSONSchema = z.object({
  role: z.literal("assistant"),
  content: z.union([z.string(), z.array(TextPartSchema), z.null()]),
  name: z.string().optional(),
  audio: z.any().optional(),
  refusal: z.string().nullable().optional(),
  toolCalls: z.array(ToolCallJSONSchema).optional(),
  thinkingBlocks: z.array(ThinkingBlockSchema).optional(),
  reasoning: ReasoningRecordSchema.optional(),
  commentary: z.array(z.string()).optional(),
  phase: MessagePhaseSchema.optional(),
  logprobs: z.array(TokenLogprobSchema).optional(),
  rawData: z.any().optional(),
  metadata: MessageMetadataSchema.optional(),
  usage: TokenUsageSchema.optional(),
  cost: CostEstimateSchema.optional(),
});

export type AssistantMessageJSON = z.infer<typeof AssistantMessageJSONSchema>;

/** An assistant message for the Responses API, with the label it came with.
 *  OpenAI asks for labels back: without them a model can take its own notes
 *  for finished answers. */
function outputMessage(content: string, phase: MessagePhase | undefined): ResponseInputItem {
  const message = { type: "message", role: "assistant", content };
  return (phase === undefined ? message : { ...message, phase }) as ResponseInputItem;
}

export class AssistantMessage extends BaseMessage implements MessageClass {
  public _role = "assistant" as const;
  public _content: string | Array<TextPart> | null;
  public _name?: string;
  public _audio?: any | null;
  public _refusal?: string | null;
  public _toolCalls?: ToolCall[];
  public _thinkingBlocks?: ThinkingBlock[];
  public _reasoning?: ReasoningRecord;
  public _commentary?: string[];
  public _phase?: MessagePhase;
  public _logprobs?: TokenLogprob[];
  public _rawData?: any;
  public _metadata?: MessageMetadata;
  public _usage?: TokenUsage;
  public _cost?: CostEstimate;

  constructor(
    content: string | Array<TextPart> | null,
    options: {
      name?: string;
      audio?: any | null;
      refusal?: string | null;
      toolCalls?: ToolCall[];
      thinkingBlocks?: ThinkingBlock[];
      /** The reasoning this reply carried, sent back only to the model
       *  that produced it. */
      reasoning?: ReasoningRecord;
      /** The progress notes the model wrote before `content`. Sent back by
       *  the Responses API only, each as a message of its own. */
      commentary?: string[];
      /** OpenAI's label for `content`, sent back with it. */
      phase?: MessagePhase;
      logprobs?: TokenLogprob[];
      rawData?: any;
      metadata?: MessageMetadata;
      usage?: TokenUsage;
      cost?: CostEstimate;
    } = {},
  ) {
    super();
    this._content = content;
    this._name = options.name;
    this._audio = options.audio;
    this._refusal = options.refusal;
    this._toolCalls = options.toolCalls;
    this._thinkingBlocks = options.thinkingBlocks;
    this._reasoning = options.reasoning;
    this._commentary = options.commentary;
    this._phase = options.phase;
    this._logprobs = options.logprobs;
    this._rawData = options.rawData;
    this._metadata = options.metadata;
    this._usage = options.usage;
    this._cost = options.cost;
  }

  get content(): string {
    return this.contentToString(this._content);
  }

  set content(value: string) {
    this._content = value;
  }

  get role() {
    return this._role;
  }

  get name(): string | undefined {
    return this._name;
  }

  get audio(): any | null | undefined {
    return this._audio;
  }

  get refusal(): string | null | undefined {
    return this._refusal;
  }

  get toolCalls(): ToolCall[] | undefined {
    return this._toolCalls;
  }

  get rawData(): any {
    return this._rawData;
  }

  /** Opaque data the caller keeps on the message. Round-tripped through
   *  toJSON/fromJSON; never read by smoltalk, never sent to a provider. */
  get metadata(): MessageMetadata | undefined {
    return this._metadata;
  }

  set metadata(value: MessageMetadata | undefined) {
    this._metadata = value;
  }

  get thinkingBlocks(): ThinkingBlock[] | undefined {
    return this._thinkingBlocks;
  }

  get reasoning(): ReasoningRecord | undefined {
    return this._reasoning;
  }

  get commentary(): string[] | undefined {
    return this._commentary;
  }

  get phase(): MessagePhase | undefined {
    return this._phase;
  }

  get logprobs(): TokenLogprob[] | undefined {
    return this._logprobs;
  }

  get usage(): TokenUsage | undefined {
    return this._usage;
  }

  get cost(): CostEstimate | undefined {
    return this._cost;
  }

  toJSON(): AssistantMessageJSON {
    return {
      role: this.role,
      content: this._content,
      name: this.name,
      audio: this.audio,
      refusal: this.refusal,
      toolCalls: this.toolCalls?.map((tc) => tc.toJSON()),
      thinkingBlocks: this._thinkingBlocks,
      reasoning: this._reasoning,
      commentary: this._commentary,
      phase: this._phase,
      logprobs: this._logprobs,
      usage: this._usage,
      cost: this._cost,
      rawData: this._rawData,
      metadata: this._metadata,
    };
  }

  static fromJSON(json: unknown): AssistantMessage {
    const result = AssistantMessageJSONSchema.safeParse(json);
    if (!result.success) {
      const logger = getLogger();
      logger.error("Failed to parse AssistantMessage:", z.prettifyError(result.error));
      // Raw payload can contain assistant content / tool args — only at debug level.
      logger.debug("AssistantMessage payload that failed to parse:", JSON.stringify(json, null, 2));
      throw new Error("Failed to parse AssistantMessage");
    }
    return new AssistantMessage(result.data.content, {
      name: result.data.name,
      audio: result.data.audio,
      refusal: result.data.refusal,
      toolCalls: result.data.toolCalls?.map((tc) => ToolCall.fromJSON(tc)),
      thinkingBlocks: result.data.thinkingBlocks,
      reasoning: result.data.reasoning,
      commentary: result.data.commentary,
      phase: result.data.phase,
      logprobs: result.data.logprobs,
      rawData: result.data.rawData,
      metadata: result.data.metadata,
      usage: result.data.usage,
      cost: result.data.cost,
    });
  }

  /** The reasoning record to send to `target`, or undefined. */
  private replayableReasoning(target?: ReplayTarget): ReasoningRecord | undefined {
    if (target === undefined || this._reasoning === undefined) return undefined;
    return canReplay(this._reasoning, target) ? this._reasoning : undefined;
  }

  toOpenAIMessage(target?: ReplayTarget): ChatCompletionMessageParam {
    const message: ChatCompletionMessageParam = {
      role: this.role,
      content: this.content,
      name: this.name,
      // OpenAI refuses an empty list.
      tool_calls: this.toolCalls?.length ? this.toolCalls.map((tc) => tc.toOpenAI()) : undefined,
    };
    const reasoning = this.replayableReasoning(target);
    if (reasoning !== undefined) {
      Object.assign(message, chatReasoningFields(reasoning));
    }
    return message;
  }

  toOpenAIResponseInputItem(target?: ReplayTarget): ResponseInputItem | ResponseInputItem[] {
    const output = this._reasoning?.responsesOutput;
    // Matched by provider only: a search is not tied to the model that made it.
    if (output !== undefined && target?.provider === this._reasoning?.provider) {
      const message = {
        text: this.content,
        commentary: this._commentary ?? [],
        phase: this._phase,
        toolCalls: this.toolCalls ?? [],
      };
      const withReasoning = this.replayableReasoning(target) !== undefined;
      return replayResponsesOutput(output as any[], message, withReasoning);
    }
    const notes = (this._commentary ?? []).map((note) => outputMessage(note, "commentary"));
    return [...notes, ...this.answerAndCallItems(target)];
  }

  /** The answer and the tool calls, each after the reasoning that led to it. */
  private answerAndCallItems(target?: ReplayTarget): ResponseInputItem[] {
    const items = this.responseInputItemsWithoutReasoning();
    const reasoning = this.replayableReasoning(target);
    if (reasoning?.format !== "responsesItems" || reasoning.responsesItems === undefined) {
      return items;
    }
    // Each reasoning item goes directly before the item it led to. One whose
    // item is gone, such as a handoff call removed from the message, is
    // dropped: the API refuses a reasoning item with nothing after it.
    const entries = reasoning.responsesItems;
    const placed: ResponseInputItem[] = [];
    for (const item of items) {
      const follows = item.type === "function_call" ? item.call_id : "message";
      for (const entry of entries) {
        if (entry.followedBy === follows) placed.push(entry.item as ResponseInputItem);
      }
      placed.push(item);
    }
    return placed;
  }

  private responseInputItemsWithoutReasoning(): ResponseInputItem[] {
    const items: ResponseInputItem[] = [];

    // If there's text content, add it as a message
    if (this.content) {
      items.push(outputMessage(this.content, this._phase));
    }

    if (this.toolCalls) {
      // Add each tool call as a function_call item
      for (const tc of this.toolCalls) {
        items.push(tc.toOpenAIResponseInputItem());
      }
    }

    return items;
  }

  /** The thinking blocks to send to `target`. With no target, every block,
   *  as before blocks recorded their provider. */
  private thinkingBlocksFor(target?: ReplayTarget): ThinkingBlock[] | undefined {
    if (target === undefined || this._thinkingBlocks === undefined) return this._thinkingBlocks;
    return replayableThinkingBlocks(this._thinkingBlocks, target);
  }

  toGoogleMessage(target?: ReplayTarget): Content {
    const parts: Part[] = [];
    // Prepend thought parts with their signatures so Gemini can resume reasoning
    const thinkingBlocks = this.thinkingBlocksFor(target);
    if (thinkingBlocks) {
      for (const block of thinkingBlocks) {
        parts.push({ thought: true, text: block.text, thoughtSignature: block.signature } as any);
      }
    }
    if (this.content) {
      parts.push({ text: this.content });
    }
    if (this.toolCalls) {
      let first = true;
      for (const tc of this.toolCalls) {
        const part = tc.toGoogle();
        if (first && !part.thoughtSignature) {
          // Gemini refuses a model turn whose first function call has no
          // signature. smoltalk's parsed Gemini reply sometimes has none (the
          // signature may have come on a text part, which the parser drops),
          // and a call another provider made never has one. Google's documented
          // placeholder passes validation. Gemini checks only the current turn;
          // older turns get it too, which is harmless.
          // https://ai.google.dev/gemini-api/docs/thought-signatures
          part.thoughtSignature = SKIP_THOUGHT_SIGNATURE;
        }
        first = false;
        parts.push(part);
      }
    }
    return { role: "model", parts };
  }

  toOllamaMessage(): Message {
    return {
      role: this.role,
      content: this.content,
      tool_calls: this.toolCalls?.map((tc) => tc.toOllama()),
    };
  }

  toAnthropicMessage(target?: ReplayTarget): {
    role: "assistant";
    content:
      | string
      | ContentBlockParam[]
      | Array<
          | { type: "thinking"; thinking: string; signature: string }
          | { type: "text"; text: string }
          | { type: "tool_use"; id: string; name: string; input: Record<string, any> }
        >;
  } {
    const kept = this.keptAnthropicContent(target);
    if (kept !== undefined) {
      return { role: "assistant", content: kept };
    }

    const hasText =
      this._content !== null &&
      this._content !== undefined &&
      (typeof this._content === "string"
        ? this._content.length > 0
        : this._content.length > 0);
    const hasToolCalls = this._toolCalls && this._toolCalls.length > 0;
    const thinkingBlocks = this.thinkingBlocksFor(target);
    const hasThinking = thinkingBlocks && thinkingBlocks.length > 0;

    // If only text and no thinking/tool calls, use string shorthand
    if (!hasToolCalls && !hasThinking) {
      return { role: "assistant", content: this.content };
    }

    const blocks: Array<
      | { type: "thinking"; thinking: string; signature: string }
      | { type: "text"; text: string }
      | { type: "tool_use"; id: string; name: string; input: Record<string, any> }
    > = [];

    // Thinking blocks must come first (Anthropic requires this ordering)
    if (hasThinking) {
      for (const block of thinkingBlocks ?? []) {
        blocks.push({ type: "thinking", thinking: block.text, signature: block.signature });
      }
    }

    if (hasText) {
      const text = this.joinedText();
      if (text) {
        blocks.push({ type: "text", text });
      }
    }

    for (const tc of this._toolCalls ?? []) {
      blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.arguments });
    }

    return { role: "assistant", content: blocks };
  }

  /** The message's text as one string: the parts of a list joined, and ""
   *  for none. */
  private joinedText(): string {
    if (this._content === null || this._content === undefined) return "";
    if (typeof this._content === "string") return this._content;
    return this._content.map((p) => p.text).join("");
  }

  /** The Anthropic reply this message kept, to send back unchanged, or
   *  undefined to rebuild it. */
  private keptAnthropicContent(target?: ReplayTarget): ContentBlockParam[] | undefined {
    if (this._reasoning?.format !== "anthropicContent") return undefined;
    const replay = replayAnthropicContent({
      record: this._reasoning,
      target,
      toolCalls: this._toolCalls ?? [],
      text: this.joinedText(),
    });
    if ("fallback" in replay) {
      getLogger().debug(`Rebuilding an Anthropic reply instead of sending it back: ${replay.fallback}`);
      return undefined;
    }
    return replay.blocks;
  }
}

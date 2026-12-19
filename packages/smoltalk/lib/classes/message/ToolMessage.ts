import { z } from "zod";
import {
  BaseMessage,
  MessageClass,
  MessageMetadata,
  MessageMetadataSchema,
} from "./BaseMessage.js";
import { ChatCompletionMessageParam } from "openai/resources";
import { Content, FunctionResponse } from "@google/genai";
import { Message } from "ollama";
import type { ResponseInputItem } from "openai/resources/responses/responses.js";
import { getLogger } from "../../util/logger.js";
import { ToolChange, ToolChangeSchema } from "./toolChange.js";

export const ToolMessageJSONSchema = z.object({
  role: z.literal("tool"),
  //content: z.union([z.string(), z.array(TextPartSchema)]),
  content: z.any(),
  name: z.string(),
  tool_call_id: z.string().default(""),
  rawData: z.any().optional(),
  metadata: MessageMetadataSchema.optional(),
  toolChange: ToolChangeSchema.optional(),
  isError: z.boolean().optional(),
});

export type ToolMessageJSON = {
  role: "tool";
  content: any;
  name: string;
  tool_call_id: string;
  rawData?: any;
  metadata?: MessageMetadata;
  toolChange?: ToolChange;
  isError?: boolean;
};

export class ToolMessage extends BaseMessage implements MessageClass {
  public _role = "tool" as const;
  // A tool result is whatever the tool returned: text, text parts, or a
  // plain value such as an array of records. Every provider conversion
  // reads it through the `content` getter, which turns any value into text.
  public _content: unknown;
  public _tool_call_id: string;
  public _rawData?: any;
  public _metadata?: MessageMetadata;
  public _name: string;
  public _toolChange?: ToolChange;
  public _isError?: boolean;

  constructor(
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
    super();
    this._content = content;
    this._tool_call_id = options.tool_call_id;
    this._rawData = options.rawData;
    this._metadata = options.metadata;
    this._name = options.name;
    this._toolChange = options.toolChange;
    this._isError = options.isError;
  }

  /** The tool failed, and the content says how. Anthropic and Gemini are told
   *  so; the others have only the content to go by. */
  get isError(): boolean {
    return this._isError === true;
  }

  /** The hidden tools that switch on or off after this message. */
  get toolChange(): ToolChange | undefined {
    return this._toolChange;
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

  get name(): string {
    return this._name;
  }

  get tool_call_id(): string {
    return this._tool_call_id;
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

  toJSON(): ToolMessageJSON {
    return {
      role: this.role,
      content: this._content,
      name: this.name,
      tool_call_id: this.tool_call_id,
      rawData: this._rawData,
      metadata: this._metadata,
      ...(this._toolChange && { toolChange: this._toolChange }),
      ...(this.isError && { isError: true }),
    };
  }

  static fromJSON(json: unknown): ToolMessage {
    const result = ToolMessageJSONSchema.safeParse(json);

    if (!result.success) {
      const logger = getLogger();
      logger.error("Failed to parse ToolMessage:", z.prettifyError(result.error));
      // Raw payload can contain tool results (file paths, secrets) — only at debug level.
      logger.debug("ToolMessage payload that failed to parse:", JSON.stringify(json, null, 2));
      throw new Error("Failed to parse ToolMessage");
    }
    // Content is kept exactly as saved. Rebuilding a non-text value as its
    // JSON text here would make a saved-and-rebuilt thread differ from one
    // that was never saved, while what a provider sees is the same either
    // way (the `content` getter stringifies both).
    return new ToolMessage(result.data.content, {
      tool_call_id: result.data.tool_call_id,
      name: result.data.name,
      rawData: result.data.rawData,
      metadata: result.data.metadata,
      toolChange: result.data.toolChange,
      isError: result.data.isError,
    });
  }

  toOpenAIMessage(): ChatCompletionMessageParam {
    return {
      role: this.role,
      content: this.content,
      tool_call_id: this.tool_call_id,
    };
  }

  toOpenAIResponseInputItem(): ResponseInputItem {
    return {
      type: "function_call_output",
      call_id: this.tool_call_id,
      output: this.content,
    } as ResponseInputItem;
  }

  toGoogleMessage(): Content {
    const functionResponse: FunctionResponse = {
      name: this.name,
      response: this.isError ? { error: this.content } : { result: this.content },
    };
    // Echo the id so Gemini can pair this response to its call by id — the
    // documented matching mechanism. Only when non-empty: current Gemini 3
    // preview models issue no ids, and an empty id is not a valid key.
    if (this.tool_call_id !== "") {
      functionResponse.id = this.tool_call_id;
    }

    return {
      role: "user",
      parts: [{ functionResponse }],
    };
  }

  toOllamaMessage(): Message {
    return {
      role: this.role,
      tool_name: this.name,
      content: this.content,
    };
  }

  // In Anthropic's API, tool results are user-role messages containing tool_result blocks.
  toAnthropicMessage(): {
    role: "user";
    content: Array<{
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: true;
    }>;
  } {
    return {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: this.tool_call_id,
          content: this.content,
          ...(this.isError && { is_error: true }),
        },
      ],
    };
  }
}

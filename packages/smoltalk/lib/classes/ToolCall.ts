import { z } from "zod";
import { getLogger } from "../util/logger.js";
import { FunctionCall } from "@google/genai";
import { ResponseInputItem } from "openai/resources/responses/responses.js";

export const ToolCallJSONSchema = z.object({
  id: z.string().default(""),
  name: z.string(),
  arguments: z.record(z.string(), z.any()).default({}),
  // Google Gemini 3 attaches an encrypted thought signature to the same part as
  // the function call; it must be echoed back verbatim during tool use.
  thoughtSignature: z.string().optional(),
  invalidArguments: z.string().optional(),
});

export type ToolCallJSON = z.infer<typeof ToolCallJSONSchema>;

export type ToolCallOptions = {
  thoughtSignature?: string;
  /** See `ToolCall.invalidArguments`. */
  invalidArguments?: string;
};

/** The arguments in a provider's JSON text, or undefined when the text is not
 *  a JSON object. No text means no arguments: that is how a stream sends a
 *  call to a tool that takes none. Some servers send `null` for the same. */
function parseArguments(text: string): Record<string, any> | undefined {
  if (text.trim() === "") {
    return {};
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed === null) {
      return {};
    }
    const isObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
    return isObject ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export class ToolCall {
  private _id: string;
  private _name: string;
  private _arguments: Record<string, any>;
  private _thoughtSignature?: string;
  private _invalidArguments?: string;

  constructor(
    id: string,
    name: string,
    args: Record<string, any> | string,
    options: ToolCallOptions = {},
  ) {
    this._id = id;
    this._name = name;
    this._thoughtSignature = options.thoughtSignature;
    this._invalidArguments = options.invalidArguments;
    if (typeof args !== "string") {
      this._arguments = args;
      return;
    }
    const parsed = parseArguments(args);
    this._arguments = parsed ?? {};
    if (parsed === undefined) {
      this._invalidArguments = args;
      getLogger().error(`The arguments for ToolCall ${name} with id ${id} are not a JSON object.`);
      // The text can hold secrets or file contents, so it goes to debug only.
      getLogger().debug(`Arguments that failed to parse for ToolCall ${id}:`, args);
    }
  }

  /** This call with other arguments, and everything else it carries. */
  withArguments(args: Record<string, any>): ToolCall {
    return new ToolCall(this._id, this._name, args, {
      thoughtSignature: this._thoughtSignature,
      invalidArguments: this._invalidArguments,
    });
  }

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  get arguments(): Record<string, any> {
    return this._arguments;
  }

  get thoughtSignature(): string | undefined {
    return this._thoughtSignature;
  }

  /** The text the model sent as arguments, when it was not a JSON object,
   *  such as a call cut off partway. `arguments` is `{}` then. Do not run
   *  such a call: tell the model its arguments did not arrive. */
  get invalidArguments(): string | undefined {
    return this._invalidArguments;
  }

  toJSON(): ToolCallJSON {
    return {
      id: this._id,
      name: this._name,
      arguments: this._arguments,
      ...(this._thoughtSignature !== undefined && {
        thoughtSignature: this._thoughtSignature,
      }),
      ...(this._invalidArguments !== undefined && {
        invalidArguments: this._invalidArguments,
      }),
    };
  }

  static fromJSON(json: unknown): ToolCall {
    const result = ToolCallJSONSchema.safeParse(json);
    if (!result.success) {
      const logger = getLogger();
      logger.error("Failed to parse ToolCall:", z.prettifyError(result.error));
      // Raw payload can contain tool-call arguments (often secrets) — only at debug level.
      logger.debug("ToolCall payload that failed to parse:", JSON.stringify(json, null, 2));
      throw new Error("Failed to parse ToolCall");
    }
    return new ToolCall(result.data.id, result.data.name, result.data.arguments, {
      thoughtSignature: result.data.thoughtSignature,
      invalidArguments: result.data.invalidArguments,
    });
  }

  toOpenAI(): any {
    return {
      id: this._id,
      type: "function" as const,
      function: {
        name: this.name,
        arguments: JSON.stringify(this.arguments),
      },
    };
  }

  /** Ollama takes a call's arguments as an object, where OpenAI takes JSON
   *  text. */
  toOllama(): any {
    return {
      ...(this._id !== "" && { id: this._id }),
      function: { name: this.name, arguments: this.arguments },
    };
  }

  toGoogle(): { functionCall: FunctionCall; thoughtSignature?: string } {
    const functionCall: FunctionCall = {
      name: this.name,
      args: this.arguments,
    };
    // Echo the id when we have one: the Gemini API pairs a functionResponse
    // back to its functionCall by id when present. Omit it when empty — current
    // Gemini 3 preview models issue no ids, and an empty id is not a valid key.
    if (this._id !== "") {
      functionCall.id = this._id;
    }

    const result: { functionCall: FunctionCall; thoughtSignature?: string } = {
      functionCall,
    };
    // Gemini 3 requires the original thought signature echoed back on the
    // function-call part; omitting it fails validation during tool use. An
    // empty string is no signature, so it is left out.
    if (this._thoughtSignature) {
      result.thoughtSignature = this._thoughtSignature;
    }
    return result;
  }

  toOpenAIResponseInputItem(): ResponseInputItem {
    return {
      type: "function_call",
      call_id: this.id,
      name: this.name,
      arguments: JSON.stringify(this.arguments),
    } as ResponseInputItem;
  }
}

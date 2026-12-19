import { EgonLog } from "../util/logger.js";
import { ChatRequest, ChatResponse, Message, Ollama } from "#ollama";
import { ToolCall as OllamaToolCall } from "#ollama";
import { ToolCall } from "../classes/ToolCall.js";
import { getLogger } from "../util/logger.js";
import { redactAttachments } from "../util/redact.js";
import {
  PromptResult,
  Result,
  SmolClient,
  SmolConfig,
  StreamChunk,
  success,
} from "../types.js";
import { zodToOpenAITool } from "../util/tool.js";
import { responseFormatToJsonSchema } from "../util/jsonSchema.js";
import { normalizeOllamaStopReason } from "../util/stopReason.js";
import { callerHeaders } from "../util/callerOptions.js";
import { resolveBaseUrl } from "../util/provider.js";
import { BaseClient, STREAM_ENDED_EARLY } from "./baseClient.js";
import { SmolError } from "../smolError.js";
import { extractHttpErrorFields } from "../util/httpError.js";
import { providerError } from "../util/providerError.js";
import { ModelName } from "../models.js";
import { CostEstimate, TokenUsage } from "../types.js";
import { Model } from "../model.js";

export const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
export type SmolOllamaConfig = SmolConfig;

/** The tool calls on an Ollama message. Older servers send no ids, which the
 *  SDK's types do not have either. */
function readToolCalls(message: Message | undefined): ToolCall[] {
  return (message?.tool_calls ?? []).map((call) => {
    const { id = "" } = call as OllamaToolCall & { id?: string };
    return new ToolCall(id, call.function.name, call.function.arguments ?? {});
  });
}

export class SmolOllama extends BaseClient implements SmolClient {
  private logger: EgonLog;
  private model: Model;
  private client: Ollama;
  constructor(config: SmolOllamaConfig) {
    super(config);
    this.logger = getLogger();
    this.model = new Model(config.model, config.provider, config.modelData);
    const apiKey = config.apiKey?.ollama;
    const headers = callerHeaders(config.headers);
    if (apiKey) {
      this.client = new Ollama({
        host: "https://cloud.ollama.com",
        headers: { ...headers, Authorization: "Bearer " + apiKey },
      });
    } else {
      const host = resolveBaseUrl("ollama", config) || DEFAULT_OLLAMA_HOST;
      this.client = new Ollama({ host, headers });
    }
  }

  getClient() {
    return this.client;
  }

  getModel(): ModelName {
    return this.model.getModel();
  }

  private calculateUsageAndCost(responseData: any): {
    usage?: TokenUsage;
    cost?: CostEstimate;
  } {
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;

    if (responseData) {
      const inputTokens = responseData.prompt_eval_count || 0;
      const outputTokens = responseData.eval_count || 0;

      usage = {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      };

      const calculatedCost = this.model.calculateCost(usage);
      if (calculatedCost) {
        cost = calculatedCost;
      }
    }

    return { usage, cost };
  }

  protected override rethrowAsSmolError(error: unknown): never {
    const http = { ...extractHttpErrorFields(error), cause: error };
    const msg = ((error as Error).message || "").toLowerCase();
    if (msg.includes("did not receive done")) {
      // Ollama's SDK words a dropped stream its own way.
      throw new SmolError(STREAM_ENDED_EARLY, { cause: error });
    }
    if (http.status !== undefined) {
      throw providerError((error as Error).message, http);
    }
    throw error;
  }

  protected override ownedRequestKeys(): string[] {
    return ["model", "messages", "tools", "format", "stream"];
  }

  private buildRequest(config: SmolConfig): ChatRequest {
    const request: ChatRequest = {
      messages: config.messages.map((msg) => msg.toOllamaMessage()),
      model: this.getModel(),
    };
    // Ollama has no field for a tool choice. Leaving the tools out is the one
    // choice it can be held to.
    if (config.tools && config.tools.length > 0 && config.toolChoice !== "none") {
      request.tools = config.tools.map((tool) =>
        zodToOpenAITool(tool.name, tool.schema, { description: tool.description }),
      );
    }
    if (config.responseFormat) {
      request.format = responseFormatToJsonSchema(config.responseFormat);
    }
    const temperature = this.resolveTemperature(config, "ollama", this.getModel());
    const { options: rawOptions, ...raw } = this.rawAttributes(config);
    const options = {
      ...rawOptions,
      ...(config.maxTokens !== undefined && { num_predict: config.maxTokens }),
      ...(temperature !== undefined && { temperature }),
    };
    if (Object.keys(options).length > 0) {
      request.options = options;
    }
    return Object.assign(request, raw);
  }

  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    const request = this.buildRequest(config);

    this.logger.debug(
      "Sending request to Ollama:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request as any);
    const signal = this.getAbortSignal(config);
    const abortHandler = signal ? () => this.client.abort() : undefined;
    if (signal && abortHandler) {
      signal.addEventListener("abort", abortHandler, { once: true });
    }
    let result;
    try {
      // @ts-ignore
      result = await this.client.chat(request);
    } catch (error) {
      this.rethrowAsSmolError(error);
    } finally {
      if (signal && abortHandler) {
        signal.removeEventListener("abort", abortHandler);
      }
    }

    this.logger.debug("Response from Ollama:", JSON.stringify(result, null, 2));
    this.statelogClient?.promptResponse(result as any);

    const output = result.message?.content || null;
    const toolCalls = readToolCalls(result.message);

    // Extract usage and calculate cost
    const { usage, cost } = this.calculateUsageAndCost(result);

    const rawStopReason = (result as any).done_reason ?? undefined;

    // Return the response, updating the chat history
    const promptResult: PromptResult = {
      output,
      toolCalls,
      usage,
      cost,
      model: this.getModel(),
      stopReason: normalizeOllamaStopReason(rawStopReason),
    };
    if (rawStopReason) {
      promptResult.rawStopReason = rawStopReason;
    }
    return success(promptResult);
  }

  async *_textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    const request = { ...this.buildRequest(config), stream: true as const };

    this.logger.debug(
      "Sending streaming request to Ollama:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request as any);

    const signal = this.getAbortSignal(config);
    const abortHandler = signal ? () => this.client.abort() : undefined;
    if (signal && abortHandler) {
      signal.addEventListener("abort", abortHandler, { once: true });
    }
    try {
      let stream;
      try {
        stream = await this.client.chat(request);
      } catch (error) {
        this.rethrowAsSmolError(error);
      }

      let content = "";
      const toolCalls: ToolCall[] = [];
      let usage: TokenUsage | undefined;
      let cost: CostEstimate | undefined;
      let lastChunk: any;

      for await (const chunk of this.readStream(
        stream,
        signal,
        (event) => event.done,
      )) {
        lastChunk = chunk;
        // Handle text content
        if (chunk.message?.content) {
          content += chunk.message.content;
          yield { type: "text", text: chunk.message.content };
        }

        // Handle tool calls
        // Ollama sends each call whole.
        toolCalls.push(...readToolCalls(chunk.message));
      }

      this.logger.debug("Streaming response completed from Ollama");

      // Extract usage from the last chunk
      if (lastChunk) {
        const usageAndCost = this.calculateUsageAndCost(lastChunk);
        usage = usageAndCost.usage;
        cost = usageAndCost.cost;
      }
      this.statelogClient?.promptResponse({ content, usage, cost });

      // Yield tool calls
      for (const toolCall of toolCalls) {
        yield { type: "tool_call", toolCall };
      }

      const rawStopReason = (lastChunk as any)?.done_reason ?? undefined;

      const result: PromptResult = {
        output: content || null,
        toolCalls,
        usage,
        cost,
        model: this.getModel(),
        stopReason: normalizeOllamaStopReason(rawStopReason),
      };
      if (rawStopReason) {
        result.rawStopReason = rawStopReason;
      }
      yield { type: "done", result };
    } finally {
      if (signal && abortHandler) {
        signal.removeEventListener("abort", abortHandler);
      }
    }
  }
}

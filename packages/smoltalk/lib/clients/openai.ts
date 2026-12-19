import { env } from "#platform";
import OpenAI from "openai";
import {
  PromptResult,
  Result,
  SmolClient,
  SmolConfig,
  StreamChunk,
  success,
  HostedToolResult,
} from "../types.js";
import { EgonLog } from "../util/logger.js";
import {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from "openai/resources";
import { ToolCall } from "../classes/ToolCall.js";
import { sdkOptions } from "../util/callerOptions.js";
import { chatToolChoice } from "../util/toolChoice.js";
import { isFunctionToolCall } from "../util/util.js";
import { getLogger } from "../util/logger.js";
import { reasoningFromParts, type ReasoningPart } from "../util/reasoning.js";
import { redactAttachments } from "../util/redact.js";
import { BaseClient, type ClientAttachmentCapabilities } from "./baseClient.js";
import { SmolContentPolicyError } from "../smolError.js";
import { openAIErrorFields } from "../util/httpError.js";
import { providerError } from "../util/providerError.js";
import { zodToOpenAITool } from "../util/tool.js";
import { responseFormatToJsonSchema } from "../util/jsonSchema.js";
import { normalizeOpenAIStopReason } from "../util/stopReason.js";
import {
  fromOpenAILogprobs,
  openAIChatLogprobParams,
  type OpenAILogprob,
} from "./logprobs.js";
import { ModelName } from "../models.js";
import { Model } from "../model.js";
import { CostEstimate, TokenUsage } from "../types.js";

export type SmolOpenAiConfig = SmolConfig;

export class SmolOpenAi extends BaseClient implements SmolClient {
  protected client: OpenAI;
  protected logger: EgonLog;
  protected model: Model;
  constructor(config: SmolOpenAiConfig) {
    super(config);
    const options = this.resolveClientOptions(config);
    this.client = new OpenAI({
      ...options,
      ...sdkOptions(config),
      dangerouslyAllowBrowser: true,
    });
    this.logger = getLogger();
    this.model = new Model(config.model, config.provider, config.modelData);
  }

  protected override attachmentCapabilities(): ClientAttachmentCapabilities {
    // Chat Completions input_audio accepts inline mp3/wav only.
    return { inputModalities: ["image", "pdf"], audioFormats: ["mp3", "wav"] };
  }

  /**
   * Build the `new OpenAI({...})` options. Subclasses override to inject a
   * different baseURL or to pull the key from a different config field. The
   * constructor adds `dangerouslyAllowBrowser` itself.
   *
   * Default behavior: read OPENAI_API_KEY (or config.apiKey.openAi). Throws
   * if the key is missing — subclasses with required keys do their own check.
   */
  protected resolveClientOptions(config: SmolConfig): {
    apiKey?: string;
    baseURL?: string;
  } {
    const apiKey = config.apiKey?.openAi || env("OPENAI_API_KEY");
    if (!apiKey) {
      throw new Error("OpenAI API key is required for SmolOpenAi client.");
    }
    return { apiKey };
  }

  /**
   * Inspect the provider-returned usage (and optionally the raw HTTP response)
   * for a USD cost figure. Returns `undefined` if the provider didn't surface
   * one, in which case `calculateUsageAndCost` falls back to the smoltalk
   * model registry. Subclasses (OpenRouter, DeepInfra, LiteLLM) override this.
   */
  protected resolveCostUsd(
    _usage: any,
    _rawResponse?: Response,
  ): number | undefined {
    return undefined;
  }

  /**
   * Extra request body fields injected on every call. Subclasses override to
   * add provider-specific request shapes (e.g. OpenRouter's `provider`
   * routing preferences). Merged into the request after the standard params
   * so it can override them.
   */
  protected buildRequestExtras(_config: SmolConfig): Record<string, unknown> {
    return {};
  }

  /**
   * Provider-run tools appended to the request's `tools` array after the
   * function tools (e.g. OpenRouter's `openrouter:web_search` server tool).
   * Subclasses override; default adds none.
   */
  protected hostedToolDefinitions(
    _config: SmolConfig,
  ): OpenAI.Chat.ChatCompletionTool[] {
    return [];
  }

  /**
   * Last change to the request's messages and tools (function and hosted)
   * before they are sent. Subclasses override to add provider-specific
   * markup, e.g. OpenRouter's cache breakpoints for Anthropic models.
   * Default returns both unchanged.
   */
  protected finalizeMessagesAndTools(
    messages: ChatCompletionMessageParam[],
    tools: OpenAI.Chat.ChatCompletionTool[] | undefined,
    _config: SmolConfig,
  ): {
    messages: ChatCompletionMessageParam[];
    tools: OpenAI.Chat.ChatCompletionTool[] | undefined;
  } {
    return { messages, tools };
  }

  /**
   * The request field carrying `config.maxTokens`. OpenAI deprecated
   * `max_tokens` in favor of `max_completion_tokens`, and its reasoning models
   * reject `max_tokens` outright. Compat servers override this to send
   * `max_tokens`, which is the field they reliably accept.
   */
  protected maxTokensParam(config: SmolConfig): Record<string, number> {
    if (config.maxTokens === undefined) {
      return {};
    }
    return { max_completion_tokens: config.maxTokens };
  }

  /** The company that ran the model, read from a completion or one stream
   *  chunk. Routers override this; a direct provider has none. */
  protected readServedBy(_body: any): string | undefined {
    return undefined;
  }

  /** Unsigned reasoning, read from a completion's message or one chunk's
   *  delta. Providers that send it override this. */
  protected readReasoning(_part: any): ReasoningPart | undefined {
    return undefined;
  }

  /** Put a reply's reasoning on its result: the text for logs, and the
   *  record that goes back to this model on the next request. */
  private addReasoning(result: PromptResult, parts: ReasoningPart[], config: SmolConfig): void {
    const { text, record } = reasoningFromParts(parts, this.replayTarget(config));
    if (text !== undefined) {
      result.reasoning = text;
    }
    if (record !== undefined) {
      result.reasoningRecord = record;
    }
  }

  /**
   * Extract provider-specific hosted-tool results (e.g. OpenRouter web_search
   * annotations) from a completion. Subclasses override; default returns none.
   */
  protected parseHostedToolResults(
    _completion: any,
    _config: SmolConfig,
  ): HostedToolResult[] {
    return [];
  }

  getClient() {
    return this.client;
  }

  getModel(): ModelName {
    return this.model.getModel();
  }

  protected calculateUsageAndCost(
    usageData: any,
    rawResponse?: Response,
  ): {
    usage?: TokenUsage;
    cost?: CostEstimate;
  } {
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;

    if (usageData) {
      const cached = usageData.prompt_tokens_details?.cached_tokens ?? 0;
      // OpenRouter reports tokens written to an explicit cache (Anthropic)
      // here. They are part of prompt_tokens and billed at the write rate.
      const cacheWrite = usageData.prompt_tokens_details?.cache_write_tokens ?? 0;
      const audioIn = usageData.prompt_tokens_details?.audio_tokens ?? 0;
      const audioOut = usageData.completion_tokens_details?.audio_tokens ?? 0;
      usage = {
        inputTokens: Math.max(
          0,
          (usageData.prompt_tokens || 0) - cached - cacheWrite - audioIn,
        ),
        outputTokens: Math.max(0, (usageData.completion_tokens || 0) - audioOut),
        totalTokens: usageData.total_tokens,
      };
      const reasoning = usageData.completion_tokens_details?.reasoning_tokens ?? 0;
      if (reasoning > 0) {
        usage.reasoningTokens = reasoning;
      }
      if (cached > 0) {
        usage.cachedInputTokens = cached;
      }
      if (cacheWrite > 0) {
        usage.cacheCreationInputTokens = cacheWrite;
      }
      if (audioIn > 0) {
        usage.inputAudioTokens = audioIn;
      }
      if (audioOut > 0) {
        usage.outputAudioTokens = audioOut;
      }

      // Prefer provider-supplied cost when available (e.g. OpenRouter
      // usage.cost, DeepInfra usage.estimated_cost, LiteLLM header).
      // Fall back to the smoltalk model-registry calculation.
      const providerCost = this.resolveCostUsd(usageData, rawResponse);
      if (typeof providerCost === "number") {
        cost = {
          inputCost: 0,
          outputCost: 0,
          totalCost: providerCost,
          currency: "USD",
        };
      } else {
        const calculatedCost = this.model.calculateCost(usage);
        if (calculatedCost) {
          cost = calculatedCost;
        }
      }
    }

    return { usage, cost };
  }

  protected override ownedRequestKeys(): string[] {
    return [
      "model",
      "messages",
      "tools",
      "response_format",
      "stream",
      "stream_options",
      "max_tokens",
      "max_completion_tokens",
      // Every extra completion is billed up to the token cap, and only the
      // first is read.
      "n",
    ];
  }

  private buildRequest(config: SmolConfig) {
    const target = this.replayTarget(config);
    const builtMessages = config.messages.map((msg) => msg.toOpenAIMessage(target));
    const functionTools = (config.tools ?? []).map((tool) =>
      zodToOpenAITool(tool.name, tool.schema, { description: tool.description }),
    );
    const builtTools = [...functionTools, ...this.hostedToolDefinitions(config)];
    const { messages, tools } = this.finalizeMessagesAndTools(
      builtMessages,
      builtTools.length > 0 ? builtTools : undefined,
      config,
    );
    const temperature = this.resolveTemperature(
      config,
      this.config.provider ?? "openai",
      this.getModel(),
    );
    const request = {
      model: this.getModel(),
      messages,
      tools,
      ...(temperature !== undefined && { temperature }),
      // OpenAI refuses these two on a request with no tools.
      ...(tools !== undefined &&
        config.toolChoice !== undefined && { tool_choice: chatToolChoice(config.toolChoice) }),
      ...(tools !== undefined &&
        config.parallelToolCalls !== undefined && {
          parallel_tool_calls: config.parallelToolCalls,
        }),
      ...(config.reasoningEffort && {
        reasoning_effort: config.reasoningEffort,
      }),
      ...openAIChatLogprobParams(config.logprobs),
      ...this.maxTokensParam(config),
      ...this.rawAttributes(config),
      ...this.buildRequestExtras(config),
    };
    if (config.responseFormat) {
      (request as any).response_format = {
        type: "json_schema",

        json_schema: {
          name: config.responseFormatOptions?.name || "response",
          schema: responseFormatToJsonSchema(config.responseFormat),
        },
      };
    }
    return request;
  }

  protected override rethrowAsSmolError(error: unknown): never {
    if (error instanceof OpenAI.APIError) {
      throw providerError(error.message, openAIErrorFields(error));
    }
    throw error;
  }

  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    const request = this.buildRequest(config);

    this.logger.debug(
      "Sending request to OpenAI:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request);

    const signal = this.getAbortSignal(config);
    let completion: any;
    let rawResponse: Response | undefined;
    try {
      const result = await this.client.chat.completions
        .create(
          {
            ...request,
            stream: false as const,
          },
          { ...(signal && { signal }) },
        )
        .withResponse();
      completion = result.data;
      rawResponse = result.response;
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    this.logger.debug(
      "Response from OpenAI:",
      JSON.stringify(completion, null, 2),
    );
    this.statelogClient?.promptResponse(completion as any);

    if (completion.choices[0]?.finish_reason === "content_filter") {
      throw new SmolContentPolicyError(
        "Content blocked by OpenAI content filter",
      );
    }

    const message: ChatCompletionMessage = completion.choices[0].message;
    // mlx_lm.server omits `content` entirely on a tool-call reply, where OpenAI
    // sends an explicit null. Coerce the missing case to null so `output`
    // honors its declared `string | null` type (a no-op for real OpenAI, whose
    // content is already string | null).
    const refused = Boolean(message.refusal);
    const output = message.content ?? message.refusal ?? null;
    const _toolCalls: ChatCompletionMessageToolCall[] | undefined =
      message.tool_calls;

    const toolCalls: ToolCall[] = [];

    if (_toolCalls) {
      for (const tc of _toolCalls) {
        if (isFunctionToolCall(tc)) {
          toolCalls.push(
            new ToolCall(tc.id, tc.function.name, tc.function.arguments),
          );
        } else {
          this.logger.warn(
            `Unsupported tool call type: ${tc.type} for tool call ID: ${tc.id}`,
          );
          this.statelogClient?.debug(`Unsupported tool call type: ${tc.type}`, {
            toolCallId: tc.id,
          });
        }
      }
    }

    // Extract usage and calculate cost. rawResponse lets subclasses read
    // response headers (e.g. LiteLLM's x-litellm-response-cost).
    const { usage, cost } = this.calculateUsageAndCost(
      completion.usage,
      rawResponse,
    );

    const hostedToolResults = this.parseHostedToolResults(completion, config);

    const rawStopReason = completion.choices[0]?.finish_reason ?? undefined;

    const logprobs = fromOpenAILogprobs(
      completion.choices[0]?.logprobs?.content,
    );

    const result: PromptResult = {
      output,
      toolCalls,
      usage,
      cost,
      model: this.getModel(),
      stopReason: refused ? "content_filter" : normalizeOpenAIStopReason(rawStopReason),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }
    if (hostedToolResults.length > 0) {
      result.hostedToolResults = hostedToolResults;
    }
    if (logprobs !== undefined) {
      result.logprobs = logprobs;
    }
    const servedBy = this.readServedBy(completion);
    if (servedBy !== undefined) {
      result.servedBy = servedBy;
    }
    const reasoning = this.readReasoning(message);
    this.addReasoning(result, reasoning === undefined ? [] : [reasoning], config);
    return success(result);
  }

  async *_textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    const request = this.buildRequest(config);

    this.logger.debug(
      "Sending streaming request to OpenAI:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request);

    const signal = this.getAbortSignal(config);
    let completion;
    try {
      completion = await this.client.chat.completions.create(
        {
          ...request,
          stream: true as const,
          stream_options: { include_usage: true },
        },
        { ...(signal && { signal }) },
      );
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    let content = "";
    let refused = false;
    const toolCallsMap = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;
    let rawStopReason: string | undefined;
    const logprobEntries: OpenAILogprob[] = [];
    let servedBy: string | undefined;
    const reasoningParts: ReasoningPart[] = [];
    // Hosted-tool results arrive spread over the stream: annotations one
    // per delta, the search count in the final usage. They are gathered
    // into a completion's shape for parseHostedToolResults.
    let rawUsage: any;
    const annotations: unknown[] = [];

    for await (const chunk of this.readStream(
      completion as AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
      signal,
      (event) => Boolean(event.choices?.[0]?.finish_reason),
    )) {
      servedBy ??= this.readServedBy(chunk);
      const chunkFinish = chunk.choices?.[0]?.finish_reason;
      if (chunkFinish) rawStopReason = chunkFinish;
      const chunkLogprobs = chunk.choices?.[0]?.logprobs?.content;
      if (chunkLogprobs) {
        logprobEntries.push(...chunkLogprobs);
      }
      // Extract usage from the final chunk
      if (chunk.usage) {
        rawUsage = chunk.usage;
        // Header-based cost (LiteLLM) is unsupported while streaming.
        // Body-based cost (OpenRouter/DeepInfra) still works because it
        // comes through chunk.usage.
        const usageAndCost = this.calculateUsageAndCost(chunk.usage);
        usage = usageAndCost.usage;
        cost = usageAndCost.cost;
      }

      if (!chunk.choices || chunk.choices.length === 0) continue;
      if (chunk.choices[0]?.finish_reason === "content_filter") {
        throw new SmolContentPolicyError(
          "Content blocked by OpenAI content filter",
        );
      }
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;

      const reasoningPart = this.readReasoning(delta);
      if (reasoningPart !== undefined) {
        reasoningParts.push(reasoningPart);
        if (reasoningPart.text !== "") {
          yield { type: "thinking", text: reasoningPart.text };
        }
      }
      const deltaAnnotations = (delta as any).annotations;
      if (Array.isArray(deltaAnnotations)) {
        annotations.push(...deltaAnnotations);
      }

      refused ||= Boolean(delta.refusal);
      const text = delta.content || delta.refusal;
      if (text) {
        content += text;
        yield { type: "text", text };
      }

      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const index = tc.index;
          if (!toolCallsMap.has(index)) {
            toolCallsMap.set(index, {
              id: tc.id || "",
              name: tc.function?.name || "",
              arguments: tc.function?.arguments || "",
            });
          } else {
            const existing = toolCallsMap.get(index)!;
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.name = tc.function.name;
            if (tc.function?.arguments)
              existing.arguments += tc.function.arguments;
          }
        }
      }
    }

    this.logger.debug("Streaming response completed from OpenAI");
    this.statelogClient?.promptResponse({ content, usage, cost });

    const toolCalls: ToolCall[] = [];
    for (const tc of toolCallsMap.values()) {
      const toolCall = new ToolCall(tc.id, tc.name, tc.arguments);
      toolCalls.push(toolCall);
      yield { type: "tool_call", toolCall };
    }

    const logprobs = fromOpenAILogprobs(logprobEntries);
    const hostedToolResults = this.parseHostedToolResults(
      { usage: rawUsage, choices: [{ message: { annotations } }] },
      config,
    );

    const result: PromptResult = {
      output: content || null,
      toolCalls,
      usage,
      cost,
      model: this.getModel(),
      stopReason: refused ? "content_filter" : normalizeOpenAIStopReason(rawStopReason),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }
    if (logprobs !== undefined) {
      result.logprobs = logprobs;
    }
    if (servedBy !== undefined) {
      result.servedBy = servedBy;
    }
    this.addReasoning(result, reasoningParts, config);
    if (hostedToolResults.length > 0) {
      result.hostedToolResults = hostedToolResults;
    }

    yield { type: "done", result };
  }
}

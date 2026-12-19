import { env } from "#platform";
import OpenAI, { type ClientOptions } from "openai";
import {
  PromptResult,
  Result,
  SmolClient,
  SmolConfig,
  StreamChunk,
  success,
} from "../types.js";
import { EgonLog } from "../util/logger.js";
import { ToolCall } from "../classes/ToolCall.js";
import { getLogger } from "../util/logger.js";
import { redactAttachments } from "../util/redact.js";
import { BaseClient } from "./baseClient.js";
import { zodToOpenAIResponsesTool } from "../util/tool.js";
import { responseFormatToJsonSchema } from "../util/jsonSchema.js";
import { normalizeOpenAIResponsesStopReason } from "../util/stopReason.js";
import { topAlternatives } from "./logprobs.js";
import { sdkOptions } from "../util/callerOptions.js";
import type { ReasoningEffort } from "../util/effort.js";
import { responsesToolChoice } from "../util/toolChoice.js";
import type { Message } from "../classes/message/index.js";
import { ModelName } from "../models.js";
import { CostEstimate, TokenUsage, HostedToolResult, WebSearchSource, WebSearchCitation } from "../types.js";
import { WEB_SEARCH, webSearchResult, applyHostedToolCost } from "../util/hostedTools.js";
import type {
  ResponseInputItem,
  ResponseStreamEvent,
} from "openai/resources/responses/responses.js";
import { Model } from "../model.js";
import { responsesReasoningEntries, responsesReasoningText } from "../util/reasoning.js";
import { responsesOutputRecord, searchedTheWeb } from "../util/responsesReplay.js";
import { isCommentary, responsesText, streamedMessages } from "../util/responsesText.js";
import type { SmolError, SmolErrorOptions } from "../smolError.js";
import { openAIErrorFields } from "../util/httpError.js";
import { providerError } from "../util/providerError.js";

export type SmolOpenAiResponsesConfig = SmolConfig;

/** The Responses API's `reasoning` request field. */
export type ResponsesReasoningParam = {
  effort?: ReasoningEffort;
  summary?: "auto";
};

/** The `reasoning` field for a request: the effort, a summary request, or
 *  both. Undefined when neither is asked for, so the request has no field. */
export function responsesReasoningParam(
  effort: SmolConfig["reasoningEffort"],
  summary: boolean,
): ResponsesReasoningParam | undefined {
  const param: ResponsesReasoningParam = {};
  if (effort !== undefined) {
    param.effort = effort;
  }
  if (summary) {
    param.summary = "auto";
  }
  if (Object.keys(param).length === 0) {
    return undefined;
  }
  return param;
}

export function openaiResponsesWebSearchEntries(hostedTools?: string[]): any[] {
  if (hostedTools && hostedTools.includes(WEB_SEARCH)) {
    return [{ type: "web_search" }];
  }
  return [];
}

export function parseOpenAIResponsesHostedTools(
  response: any,
  provider: string,
): HostedToolResult[] {
  const queries: string[] = [];
  const sources: WebSearchSource[] = [];
  const citations: WebSearchCitation[] = [];
  const raw: any[] = [];
  let callCount = 0;
  for (const item of response.output || []) {
    if (item.type === "web_search_call") {
      raw.push(item);
      callCount += 1;
      // action.query is present for `search` actions but not always (e.g. open_page).
      const query = item.action?.query;
      if (typeof query === "string") {
        queries.push(query);
      }
    } else if (item.type === "message") {
      for (const part of item.content || []) {
        for (const ann of part.annotations || []) {
          if (ann.type === "url_citation" && typeof ann.url === "string") {
            citations.push({ url: ann.url, title: ann.title, startIndex: ann.start_index, endIndex: ann.end_index });
            sources.push({ url: ann.url, title: ann.title });
          }
        }
      }
    }
  }
  if (callCount === 0 && citations.length === 0) {
    return [];
  }
  return [webSearchResult(provider, { queries, sources, citations, callCount, raw })];
}

export class SmolOpenAiResponses extends BaseClient implements SmolClient {
  private client: OpenAI;
  private logger: EgonLog;
  private model: Model;

  constructor(config: SmolOpenAiResponsesConfig) {
    super(config);
    this.client = new OpenAI({
      dangerouslyAllowBrowser: true,
      ...sdkOptions(config),
      ...this.clientOptions(config),
    });
    this.logger = getLogger();
    this.model = new Model(config.model, config.provider, config.modelData);
  }

  /** The OpenAI client's credential and address. A client for the same API
   *  with another credential overrides this. It runs in the constructor, so
   *  an override must not read the instance's fields. */
  protected clientOptions(config: SmolConfig): ClientOptions {
    const apiKey = config.apiKey?.openAi || env("OPENAI_API_KEY");
    if (!apiKey) {
      throw new Error(
        "OpenAI API key is required for SmolOpenAiResponses client.",
      );
    }
    return { apiKey };
  }

  getClient() {
    return this.client;
  }

  getModel(): ModelName {
    return this.model.getModel();
  }

  /**
   * The conversation as `input`, and the text that goes in `instructions`.
   *
   * System messages go in `input` as developer messages, in their place.
   * The ones that open the chat then begin every request the same way, which
   * is what OpenAI caches. In `instructions`, one message that changes breaks
   * the cache for everything: older models put `instructions` first, and
   * GPT-6.2 and later never cache them.
   *
   * Those later models do read `instructions` after `input`, so a system
   * message pushed partway through the chat goes there instead. Removing it
   * on a later turn then leaves the earlier turns cached, and their
   * reasoning in use. Measured 2026-12-18; see CLAUDE.md.
   *
   * This suits a short-lived note, which is what Perry pushes. A later system
   * message that stays in the history loses its place: the model reads every
   * one of them together, after the conversation.
   */
  private convertMessages(config: SmolConfig): {
    instructions: string | undefined;
    input: ResponseInputItem[];
  } {
    const target = this.replayTarget(config);
    const isSystem = (msg: Message) => msg.role === "system" || msg.role === "developer";
    const chatStart = config.messages.findIndex((msg) => !isSystem(msg));
    const lateGoInInstructions = this.textModelEntry(config)?.instructionsAfterInput === true;
    const goesInInstructions = (msg: Message, position: number) =>
      lateGoInInstructions && isSystem(msg) && chatStart !== -1 && position > chatStart;

    const late = config.messages.filter(goesInInstructions);
    const inPlace = config.messages.filter((msg, position) => !goesInInstructions(msg, position));
    return {
      instructions: late.length > 0 ? late.map((msg) => msg.content).join("\n\n") : undefined,
      input: inPlace.flatMap((msg) => msg.toOpenAIResponseInputItem(target)),
    };
  }

  protected override ownedRequestKeys(): string[] {
    return ["model", "input", "instructions", "tools", "stream", "max_output_tokens"];
  }

  protected buildRequest(config: SmolConfig) {
    const { instructions, input } = this.convertMessages(config);

    const request: {
      model: string;
      input: ResponseInputItem[];
      instructions?: string;
      tools?: any[];
      temperature?: number;
      max_output_tokens?: number;
      parallel_tool_calls?: boolean;
      text?: any;
      [key: string]: any;
    } = {
      model: this.getModel(),
      input,
    };

    if (instructions) {
      request.instructions = instructions;
    }

    if (config.tools && config.tools.length > 0) {
      request.tools = config.tools.map((tool) =>
        zodToOpenAIResponsesTool(tool.name, tool.schema, {
          description: tool.description,
        }),
      );
    }

    const hostedEntries = openaiResponsesWebSearchEntries(config.hostedTools);
    if (hostedEntries.length > 0) {
      const existing = Array.isArray(request.tools) ? request.tools : [];
      request.tools = [...existing, ...hostedEntries];
    }

    if (config.toolChoice !== undefined && request.tools !== undefined) {
      request.tool_choice = responsesToolChoice(config.toolChoice);
    }

    const temperature = this.resolveTemperature(config, "openai-responses", this.getModel());
    if (temperature !== undefined) {
      request.temperature = temperature;
    }

    if (config.maxTokens !== undefined) {
      request.max_output_tokens = config.maxTokens;
    }

    if (config.parallelToolCalls !== undefined) {
      request.parallel_tool_calls = config.parallelToolCalls;
    }

    if (config.responseFormat) {
      request.text = {
        format: {
          type: "json_schema",
          name: config.responseFormatOptions?.name || "response",
          schema: responseFormatToJsonSchema(config.responseFormat),
        },
      };
    }

    const reasoning = responsesReasoningParam(
      config.reasoningEffort,
      config.reasoningSummary === true && this.isReasoningModel(config),
    );
    if (reasoning !== undefined) {
      request.reasoning = reasoning;
    }

    if (config.logprobs !== undefined) {
      request.include = ["message.output_text.logprobs"];
      const top = topAlternatives(config.logprobs);
      if (top !== undefined) {
        request.top_logprobs = top;
      }
    }

    if (this.asksForEncryptedReasoning(config)) {
      // smoltalk resends the whole conversation and never sets
      // previous_response_id, so OpenAI keeps no reasoning between calls.
      // The encrypted items come back on the reply and go back with it.
      request.include = [...(request.include ?? []), "reasoning.encrypted_content"];
    }

    const { text, include, ...raw } = this.rawAttributes(config);
    // These two hold both what smoltalk asks for and what it has no option
    // for, such as `text.verbosity`, so the caller's are added to its own.
    if (text !== undefined) {
      request.text = { ...text, ...request.text };
    }
    if (include !== undefined) {
      request.include = [...new Set([...(request.include ?? []), ...include])];
    }
    return Object.assign(request, raw);
  }

  /** True for a model the registry marks as reasoning, when records are
   *  being sent back. Any other model gets the request it got before. */
  private asksForEncryptedReasoning(config: SmolConfig): boolean {
    const target = this.replayTarget(config);
    if (target === undefined || !target.replayRecords) {
      return false;
    }
    return this.isReasoningModel(config);
  }

  /** Put a reply's reasoning items on its result: the summary text for
   *  logs, and the record that goes back to this model. A reply that
   *  searched the web keeps its whole output in the record. */
  private addReasoning(result: PromptResult, output: any[], config: SmolConfig): void {
    const text = responsesReasoningText(output);
    if (text !== "") {
      result.reasoning = text;
    }
    const target = this.replayTarget(config);
    if (target === undefined) {
      return;
    }
    if (searchedTheWeb(output)) {
      result.reasoningRecord = responsesOutputRecord(output, target);
      return;
    }
    // This record names only "message", the one `output` becomes, so it has no
    // place for the reasoning that led to a note kept apart from the answer.
    const notesLeftOut = result.commentary !== undefined;
    const entries = responsesReasoningEntries(
      output,
      (message) => notesLeftOut && isCommentary(message),
    );
    if (entries.length === 0) {
      return;
    }
    result.reasoningRecord = {
      provider: target.provider,
      model: target.model,
      text: "",
      format: "responsesItems",
      responsesItems: entries,
    };
  }


  protected calculateUsageAndCost(usageData: any): {
    usage?: TokenUsage;
    cost?: CostEstimate;
  } {
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;

    if (usageData) {
      const cached = usageData.input_tokens_details?.cached_tokens ?? 0;
      // Part of input_tokens, and billed above the input rate.
      const cacheWrite = usageData.input_tokens_details?.cache_write_tokens ?? 0;
      const reasoning = usageData.output_tokens_details?.reasoning_tokens ?? 0;
      usage = {
        inputTokens: Math.max(0, (usageData.input_tokens || 0) - cached - cacheWrite),
        outputTokens: usageData.output_tokens || 0,
        totalTokens: usageData.total_tokens,
      };
      if (reasoning > 0) {
        usage.reasoningTokens = reasoning;
      }
      if (cacheWrite > 0) {
        usage.cacheCreationInputTokens = cacheWrite;
      }
      if (cached > 0) {
        usage.cachedInputTokens = cached;
      }

      const calculatedCost = this.model.calculateCost(usage);
      if (calculatedCost) {
        cost = calculatedCost;
      }
    }

    return { usage, cost };
  }

  /** The SmolError for an error OpenAI reported, by its code first and its
   *  HTTP status second. Used for errors on the HTTP response and for a
   *  `response.failed` event in a stream, which has a code and no status. */
  protected smolErrorForCode(message: string, options: SmolErrorOptions): SmolError {
    return providerError(message, options);
  }

  protected override rethrowAsSmolError(error: unknown): never {
    if (error instanceof OpenAI.APIError) {
      throw this.smolErrorForCode(error.message, openAIErrorFields(error));
    }
    throw error;
  }

  /** The provider a hosted tool's result names, which decides its catalog
   *  price: the name this client was built under. */
  private hostedToolProvider(): string {
    return this.config.provider ?? "openai-responses";
  }

  /** The error for a response whose status is `failed`, streamed or not: the
   *  reply stopped, and what came before that is not a reply. */
  private failedResponseError(response: any): SmolError {
    const error = response?.error;
    const message =
      typeof error?.message === "string" && error.message !== ""
        ? error.message
        : "The response failed.";
    return this.smolErrorForCode(message, {
      ...openAIErrorFields(error ?? {}),
      cause: response,
    });
  }

  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    const request = this.buildRequest(config);

    this.logger.debug(
      "Sending request to OpenAI Responses API:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request);

    const signal = this.getAbortSignal(config);
    let response;
    try {
      response = await this.client.responses.create(
        {
          ...request,
          stream: false,
        },
        { ...(signal && { signal }) },
      );
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    this.logger.debug(
      "Response from OpenAI Responses API:",
      JSON.stringify(response, null, 2),
    );
    this.statelogClient?.promptResponse(response as any);

    if (response.status === "failed") {
      throw this.failedResponseError(response);
    }

    const reply = responsesText(response.output);

    const toolCalls: ToolCall[] = [];
    for (const item of response.output) {
      if (item.type === "function_call") {
        toolCalls.push(new ToolCall(item.call_id, item.name, item.arguments));
      }
    }

    const { usage, cost } = this.calculateUsageAndCost(response.usage);
    const parsed = parseOpenAIResponsesHostedTools(response, this.hostedToolProvider());
    const { results: hostedToolResults, cost: finalCost } = applyHostedToolCost(
      parsed,
      cost,
      this.getModel(),
      this.config.modelData,
    );

    const incompleteReason = (response as any).incomplete_details?.reason;
    const rawStopReason = incompleteReason ?? response.status ?? undefined;

    const result: PromptResult = {
      output: reply.output,
      toolCalls,
      usage,
      cost: finalCost,
      model: this.getModel(),
      stopReason: reply.refused
        ? "content_filter"
        : normalizeOpenAIResponsesStopReason(response.status, incompleteReason, toolCalls.length > 0),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }
    if (hostedToolResults.length > 0) {
      result.hostedToolResults = hostedToolResults;
    }
    if (reply.commentary !== undefined) {
      result.commentary = reply.commentary;
    }
    if (reply.phase !== undefined) {
      result.phase = reply.phase;
    }
    if (reply.logprobs !== undefined) {
      result.logprobs = reply.logprobs;
    }
    this.addReasoning(result, response.output, config);
    return success(result);
  }

  async *_textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    const request = this.buildRequest(config);

    this.logger.debug(
      "Sending streaming request to OpenAI Responses API:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request);

    const signal = this.getAbortSignal(config);
    // The raw events, not the SDK's `responses.stream()` helper: its
    // accumulator throws on any event type it doesn't know ("Unhandled
    // response stream event: unknown"), and providers send new ones, such
    // as the ChatGPT plan's `response.metadata`. This loop builds the reply
    // from the events itself and skips the ones it doesn't use.
    let stream;
    try {
      stream = await this.client.responses.create(
        { ...request, stream: true },
        { ...(signal && { signal }) },
      );
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    const messages = streamedMessages();
    const functionCalls = new Map<
      string,
      { name: string; arguments: string; call_id: string }
    >();
    let finalResponse: any;
    let summaryPart: string | undefined;
    // Every finished output item, in order, so a reasoning item can be
    // matched to the item that followed it.
    const outputItems: any[] = [];

    for await (const event of this.readStream(
      stream as AsyncIterable<ResponseStreamEvent>,
      signal,
      ({ type }) => type === "response.completed" || type === "response.incomplete",
    )) {
      if (
        event.type === "response.completed" ||
        event.type === "response.incomplete"
      ) {
        finalResponse = (event as any).response;
      }
      switch (event.type) {
        // The SDK does not throw on this event. The text and tool calls that
        // came before it are not a reply.
        case "response.failed": {
          throw this.failedResponseError((event as any).response);
        }

        case "response.output_text.delta": {
          yield messages.addText(event);
          break;
        }

        case "response.output_text.done": {
          // The SDK types a score's token as optional; the API always sends it.
          messages.addScores(event as any);
          break;
        }

        // The name and call_id come on the item, here and again on
        // response.output_item.done. The argument events carry neither.
        case "response.output_item.added": {
          if (event.item.type === "message") {
            messages.start({ ...event, item: event.item });
          }
          if (event.item.type === "function_call") {
            functionCalls.set(event.item.id!, {
              name: event.item.name,
              arguments: "",
              call_id: event.item.call_id,
            });
          }
          break;
        }

        case "response.function_call_arguments.delta": {
          const existing = functionCalls.get(event.item_id);
          if (existing) {
            existing.arguments += event.delta;
          } else {
            functionCalls.set(event.item_id, {
              name: "",
              arguments: event.delta,
              call_id: "",
            });
          }
          break;
        }

        case "response.function_call_arguments.done": {
          const entry = functionCalls.get(event.item_id);
          if (entry) {
            entry.arguments = event.arguments;
          } else {
            functionCalls.set(event.item_id, {
              name: "",
              arguments: event.arguments,
              call_id: "",
            });
          }
          break;
        }

        case "response.output_item.done": {
          if (event.item.type === "message") {
            outputItems.push(messages.finish({ ...event, item: event.item }));
          } else {
            outputItems.push(event.item);
          }
          if (event.item.type === "function_call") {
            const entry = functionCalls.get(event.item.id!);
            if (entry) {
              entry.call_id = event.item.call_id;
              entry.name = event.item.name;
            } else {
              functionCalls.set(event.item.id!, {
                name: event.item.name,
                arguments: event.item.arguments,
                call_id: event.item.call_id,
              });
            }
          }
          break;
        }

        // A summary comes in parts, which `reasoning` joins with a blank line.
        case "response.reasoning_summary_text.delta": {
          const part = `${event.output_index}:${event.summary_index}`;
          const startsAnother = summaryPart !== undefined && part !== summaryPart;
          summaryPart = part;
          yield { type: "thinking", text: (startsAnother ? "\n\n" : "") + event.delta };
          break;
        }

        case "response.refusal.delta": {
          yield messages.addRefusal(event);
          break;
        }
      }
    }

    // A reply that stopped at its token limit is paid for like any other.
    const { usage, cost } = this.calculateUsageAndCost(finalResponse.usage);

    this.logger.debug("Streaming response completed from OpenAI Responses API");
    const reply = responsesText(messages.all());
    this.statelogClient?.promptResponse({
      content: reply.output,
      commentary: reply.commentary,
      usage,
      cost,
    });

    const toolCalls: ToolCall[] = [];
    for (const fc of functionCalls.values()) {
      const toolCall = new ToolCall(fc.call_id, fc.name, fc.arguments);
      toolCalls.push(toolCall);
      yield { type: "tool_call", toolCall };
    }

    const incompleteReason = finalResponse?.incomplete_details?.reason;
    const rawStopReason = incompleteReason ?? finalResponse?.status ?? undefined;

    // From the items as they finished. On a ChatGPT plan the finished
    // response has none. A server that sends no item events has them only
    // there.
    const finishedItems = outputItems.length > 0 ? outputItems : finalResponse.output;
    const { results: hostedToolResults, cost: finalCost } = applyHostedToolCost(
      parseOpenAIResponsesHostedTools({ output: finishedItems }, this.hostedToolProvider()),
      cost,
      this.getModel(),
      this.config.modelData,
    );

    const result: PromptResult = {
      output: reply.output,
      toolCalls,
      usage,
      cost: finalCost,
      model: this.getModel(),
      stopReason: reply.refused
        ? "content_filter"
        : normalizeOpenAIResponsesStopReason(finalResponse.status, incompleteReason, toolCalls.length > 0),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }
    if (hostedToolResults.length > 0) {
      result.hostedToolResults = hostedToolResults;
    }
    if (reply.commentary !== undefined) {
      result.commentary = reply.commentary;
    }
    if (reply.phase !== undefined) {
      result.phase = reply.phase;
    }
    if (reply.logprobs !== undefined) {
      result.logprobs = reply.logprobs;
    }
    this.addReasoning(result, outputItems, config);

    yield { type: "done", result };
  }
}

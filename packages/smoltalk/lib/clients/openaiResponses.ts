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
import { sanitizeAttributes } from "../util/util.js";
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
import {
  SmolContentPolicyError,
  SmolContextWindowExceededError,
  SmolError,
  SmolQuotaError,
  smolErrorForStatus,
  type SmolErrorOptions,
} from "../smolError.js";
import { extractHttpErrorFields } from "../util/httpError.js";

export type SmolOpenAiResponsesConfig = SmolConfig;

/** The Responses API's `reasoning` request field. */
export type ResponsesReasoningParam = {
  effort?: "low" | "medium" | "high";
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

/** The error for a stream that ended with neither `response.completed` nor
 *  `response.incomplete`. It says "stream ended" so a caller that sorts
 *  transport drops by message (Agency does) can retry it. */
export const RESPONSE_STREAM_ENDED_EARLY =
  "The response stream ended before the response finished.";

/** An OpenAI error's `code` and `param` as SmolError options, leaving out
 *  the ones the provider did not send. */
function providerErrorFields(
  code: unknown,
  param: unknown,
): Pick<SmolErrorOptions, "code" | "param"> {
  const fields: Pick<SmolErrorOptions, "code" | "param"> = {};
  if (typeof code === "string") {
    fields.code = code;
  }
  if (typeof param === "string") {
    fields.param = param;
  }
  return fields;
}

export class SmolOpenAiResponses extends BaseClient implements SmolClient {
  private client: OpenAI;
  private logger: EgonLog;
  private model: Model;

  constructor(config: SmolOpenAiResponsesConfig) {
    super(config);
    this.client = new OpenAI({
      dangerouslyAllowBrowser: true,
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

  private convertMessages(config: SmolConfig): {
    instructions: string | undefined;
    input: ResponseInputItem[];
  } {
    const systemParts: string[] = [];
    const input: ResponseInputItem[] = [];
    const target = this.replayTarget(config);

    config.messages.forEach((msg) => {
      if (msg.role === "system" || msg.role === "developer") {
        // Collect all system/developer messages as instructions
        systemParts.push(msg.content);
        return;
      }

      // Use the message's toOpenAIResponseInputItem method
      const items = msg.toOpenAIResponseInputItem(target);
      if (Array.isArray(items)) {
        input.push(...items);
      } else {
        input.push(items);
      }
    });

    const instructions =
      systemParts.length > 0 ? systemParts.join("\n\n") : undefined;

    return { instructions, input };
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

    Object.assign(request, sanitizeAttributes(config.rawAttributes));

    return request;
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
      usage = {
        inputTokens: Math.max(0, (usageData.input_tokens || 0) - cached),
        outputTokens: usageData.output_tokens || 0,
        totalTokens: usageData.total_tokens,
      };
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
    switch (options.code) {
      case "context_length_exceeded":
        return new SmolContextWindowExceededError(message, options);
      case "content_policy_violation":
        return new SmolContentPolicyError(message, options);
      case "insufficient_quota":
        return new SmolQuotaError(message, options);
    }
    return smolErrorForStatus(message, options);
  }

  private rethrowAsSmolError(error: unknown): never {
    if (error instanceof OpenAI.APIError) {
      throw this.smolErrorForCode(error.message, {
        ...extractHttpErrorFields(error),
        ...providerErrorFields(error.code, error.param),
        cause: error,
      });
    }
    throw error;
  }

  /** The provider a hosted tool's result names, which decides its catalog
   *  price: the name this client was built under. */
  private hostedToolProvider(): string {
    return this.config.provider ?? "openai-responses";
  }

  /** The stream's events. An error partway through the stream gets the
   *  same mapping as on the sync path. */
  private async *readEvents(
    stream: AsyncIterable<ResponseStreamEvent>,
  ): AsyncGenerator<ResponseStreamEvent> {
    try {
      for await (const event of stream) {
        yield event;
      }
    } catch (error) {
      this.rethrowAsSmolError(error);
    }
  }

  /** The error for a `response.failed` event: the reply stopped, and what
   *  streamed before it is not a reply. */
  private failedResponseError(event: any): SmolError {
    const error = event.response?.error;
    const message =
      typeof error?.message === "string" && error.message !== ""
        ? error.message
        : "The response failed.";
    return this.smolErrorForCode(message, {
      ...providerErrorFields(error?.code, error?.param),
      cause: event,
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
      stopReason: normalizeOpenAIResponsesStopReason(
        response.status,
        incompleteReason,
        toolCalls.length > 0,
      ),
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
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;
    let finalResponse: any;
    // Every finished output item, in order, so a reasoning item can be
    // matched to the item that followed it.
    const outputItems: any[] = [];

    for await (const event of this.readEvents(stream as AsyncIterable<ResponseStreamEvent>)) {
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
          throw this.failedResponseError(event);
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

        case "response.completed": {
          const usageAndCost = this.calculateUsageAndCost(event.response.usage);
          usage = usageAndCost.usage;
          cost = usageAndCost.cost;
          break;
        }
      }
    }

    // The SDK's raw stream ends quietly when its signal is aborted. Without
    // this, a reply the caller cancelled would look like a dropped
    // connection, which callers retry.
    if (signal?.aborted) {
      this.rethrowAsSmolError(new OpenAI.APIUserAbortError());
    }

    // A reply is finished only by response.completed or response.incomplete.
    // Without either, the connection stopped partway, and the text and tool
    // calls so far may be cut short.
    if (finalResponse === undefined) {
      throw new SmolError(RESPONSE_STREAM_ENDED_EARLY);
    }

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
      stopReason: normalizeOpenAIResponsesStopReason(
        finalResponse?.status,
        incompleteReason,
        toolCalls.length > 0,
      ),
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

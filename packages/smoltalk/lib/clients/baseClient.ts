import { assistantMessage, type Message } from "../classes/message/index.js";
import {
  failedValidationMessage,
  returnedUndefinedMessage,
} from "./validationRetry.js";
import { getLogger } from "../util/logger.js";
import { ModelName } from "../models.js";
import { SmolError, SmolStructuredOutputError } from "../smolError.js";
import { getStatelogClient, StatelogClient } from "../statelogClient.js";
import { stripCodeFence } from "../util/util.js";
import {
  PromptResult,
  Result,
  SmolClient,
  SmolConfig,
  StreamChunk,
  combinedSpend,
  success,
  failure,
} from "../types.js";
import { validateHostedTools } from "../util/hostedTools.js";
import { repairStringifiedArguments } from "../util/toolArguments.js";
import { ToolCall } from "../classes/ToolCall.js";
import { resolveMessageAttachments, messagesHaveAttachments, DEFAULT_MAX_ATTACHMENT_BYTES } from "./resolveAttachments.js";
import {
  neededInputModalities,
  MODALITIES_REQUIRING_DECLARATION,
} from "../util/modalities.js";
import {
  getModel,
  isTextModel,
  modelAcceptsTemperature,
  modelSupportsInputModality,
  resolveModelForProvider,
  type TextModel,
} from "../models.js";
import { unownedAttributes } from "../util/callerOptions.js";
import { startDeadline } from "../util/deadline.js";
import { supportedEffort } from "../util/effort.js";
import { toolChoiceProblem, unforced } from "../util/toolChoice.js";
import { resolveProvider } from "../util/provider.js";
import { providerError } from "../util/providerError.js";
import { isUnconstrainedSchema } from "../util/jsonSchema.js";
import { z } from "zod";
import { withReasoningText, type ReplayTarget } from "../util/reasoning.js";

const DEFAULT_NUM_RETRIES = 2;

/** The error for a stream that stopped before the event that finishes a
 *  reply. It says "stream ended" so a caller that sorts transport drops by
 *  message (Agency does) can retry it. */
export const STREAM_ENDED_EARLY =
  "The response stream ended before the response finished.";

function structuredOutputError(retries: number, reason: string): SmolStructuredOutputError {
  const attempts = retries + 1;
  return new SmolStructuredOutputError(
    `Failed to get valid response after ${attempts} ${attempts === 1 ? "attempt" : "attempts"}: ${reason}`,
  );
}

export type ClientAttachmentCapabilities = {
  /** Non-audio attachment modalities this client's serializers can render. */
  inputModalities: readonly ("image" | "pdf")[];
  /** Audio containers (by primary extension) accepted inline; empty = no audio. */
  audioFormats: readonly string[];
};

function clientSupportsAttachment(
  capabilities: ClientAttachmentCapabilities,
  modality: string,
): boolean {
  if (modality === "audio") {
    return capabilities.audioFormats.length > 0;
  }
  if (modality === "image" || modality === "pdf") {
    return capabilities.inputModalities.includes(modality);
  }
  return false;
}

export class BaseClient implements SmolClient {
  protected config: SmolConfig;
  protected statelogClient?: StatelogClient;
  private temperatureWarned = false;

  constructor(config: SmolConfig) {
    this.config = config || {};
    if (this.config.logLevel) {
      getLogger(this.config.logLevel);
    }
    if (this.config.statelog) {
      this.statelogClient = getStatelogClient(this.config.statelog as any);
    }
  }
  /** The model a request is being built for, which decides what reasoning
   *  goes back. It is the provider and model this client was built for,
   *  which are what the request is sent to, even when a call's config
   *  names another model. Undefined when the provider is not known, as for
   *  a client built directly without one: then nothing is sent back and no
   *  record is made. The provider is the name `getClient` resolved, so a
   *  provider added with `registerProvider` is named as registered. */
  protected replayTarget(config: SmolConfig): ReplayTarget | undefined {
    const provider = this.config.provider;
    if (provider === undefined) {
      return undefined;
    }
    return {
      provider,
      model: this.config.model,
      replayRecords: (config.replayReasoning ?? this.config.replayReasoning) !== false,
    };
  }

  /** The registry's entry for this client's model, or undefined when it is
   *  not a text model the registry knows. */
  protected textModelEntry(config: SmolConfig): TextModel | undefined {
    const modelData = config.modelData ?? this.config.modelData;
    const { provider, model } = this.config;
    const entry =
      provider === undefined
        ? getModel(model, modelData)
        : resolveModelForProvider(provider, model, modelData);
    return entry !== undefined && isTextModel(entry) ? entry : undefined;
  }

  /** Why this call's `toolChoice` cannot be sent, or undefined when it can.
   *  A client adds what only its provider refuses. */
  protected toolChoiceProblem(config: SmolConfig): string | undefined {
    return toolChoiceProblem(config, this.textModelEntry(config));
  }

  /** The request fields this client builds from the caller's options, which
   *  `rawAttributes` therefore cannot set. */
  protected ownedRequestKeys(): string[] {
    return ["model", "messages", "tools"];
  }

  /** The caller's `rawAttributes`, without the fields the client builds. */
  protected rawAttributes(config: SmolConfig): Record<string, any> {
    return unownedAttributes(config.rawAttributes, this.ownedRequestKeys());
  }

  /** True when the registry marks this client's model as one that reasons,
   *  looked up under this client's provider. False when the provider is not
   *  known. Reads only the registry: `replayReasoning` is not about whether
   *  the model reasons. */
  protected isReasoningModel(config: SmolConfig): boolean {
    return this.config.provider !== undefined && this.textModelEntry(config)?.reasoning !== undefined;
  }



  /**
   * The temperature to send. A model the registry marks
   * `temperatureSupported: false` returns a 400 for a non-default
   * temperature, so it is dropped instead. The warning is logged once per
   * client, not on every tool round or validation retry. Models the
   * registry doesn't know get the temperature as given.
   */
  protected resolveTemperature(
    config: SmolConfig,
    provider: string,
    modelName: ModelName,
  ): number | undefined {
    if (config.temperature === undefined) {
      return undefined;
    }
    if (modelAcceptsTemperature(provider, modelName, config.modelData)) {
      return config.temperature;
    }
    if (!this.temperatureWarned) {
      this.temperatureWarned = true;
      getLogger().warn(
        `${modelName} does not accept temperature; ignoring temperature ${config.temperature}.`,
      );
    }
    return undefined;
  }

  protected getAbortSignal(
    promptConfig: SmolConfig,
  ): AbortSignal | undefined {
    return promptConfig.abortSignal;
  }

  protected isAbortError(err: unknown): boolean {
    return (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof DOMException && err.name === "TimeoutError") ||
      (err instanceof Error && err.name === "AbortError") ||
      (err instanceof Error && err.name === "TimeoutError")
    );
  }

  /** Whether a call failed because it was aborted. The signal is checked
   *  too, because the OpenAI and Anthropic SDKs throw their own abort error,
   *  which has no name of its own. */
  private wasAborted(err: unknown, config: SmolConfig): boolean {
    return this.isAbortError(err) || config.abortSignal?.aborted === true;
  }

  /** Throw a provider's error as the SmolError that fits it. Each client
   *  overrides this with its provider's codes and messages. */
  protected rethrowAsSmolError(error: unknown): never {
    throw error;
  }

  /** Whether a stream that ends with no finish event was cut off. A client
   *  for servers that may never send one overrides this with false: its
   *  stream then ends as a reply, with a warning. */
  protected alwaysSendsFinish(): boolean {
    return true;
  }

  /**
   * A provider's stream events, read so that a reply which did not finish
   * never looks like one that did. Every client reads its stream through
   * this, and says which event finishes a reply.
   *
   * - A provider error partway through is thrown as a SmolError.
   * - An abort is thrown as an abort. The OpenAI and Anthropic SDKs end
   *   their streams quietly when the signal fires.
   * - A stream that ends with no finish event throws STREAM_ENDED_EARLY.
   */
  protected async *readStream<Event>(
    stream: AsyncIterable<Event>,
    signal: AbortSignal | undefined,
    finishes: (event: Event) => boolean,
  ): AsyncGenerator<Event> {
    let finished = false;
    try {
      for await (const event of stream) {
        finished ||= finishes(event);
        yield event;
      }
    } catch (error) {
      this.throwStreamError(error);
    }
    if (finished) {
      // Even when the signal fired a moment later: the reply is whole, and
      // it was paid for.
      return;
    }
    if (signal?.aborted) {
      throw new DOMException("Request was aborted", "AbortError");
    }
    if (this.alwaysSendsFinish()) {
      throw new SmolError(STREAM_ENDED_EARLY);
    }
    getLogger().warn(
      `${this.config.provider} ended its stream without saying the reply finished. The reply may be cut short.`,
    );
  }

  /** Whether an error is the SDK's own word for a connection that broke. An
   *  SDK that wraps the transport's error hides the wording a caller sorts
   *  drops by. */
  protected isLostConnection(_error: unknown): boolean {
    return false;
  }

  private throwStreamError(error: unknown): never {
    if (this.isAbortError(error)) {
      throw error;
    }
    if (this.isLostConnection(error)) {
      throw new SmolError(STREAM_ENDED_EARLY, { cause: error });
    }
    try {
      this.rethrowAsSmolError(error);
    } catch (mapped) {
      if (mapped instanceof SmolError) {
        throw mapped;
      }
      const message = mapped instanceof Error ? mapped.message : String(mapped);
      throw providerError(message, { cause: mapped });
    }
  }

  text(
    promptConfig: SmolConfig & { stream: true },
  ): AsyncGenerator<StreamChunk>;
  text(
    promptConfig: SmolConfig & { stream?: false },
  ): Promise<Result<PromptResult>>;
  text(
    promptConfig: SmolConfig,
  ): Promise<Result<PromptResult>> | AsyncGenerator<StreamChunk> {
    if (promptConfig.stream) {
      return this.textStream(promptConfig);
    } else {
      return this.textSync(promptConfig);
    }
  }

  checkMessageLimit(promptConfig: SmolConfig): Result<PromptResult> | null {
    if (
      promptConfig.maxMessages !== undefined &&
      promptConfig.messages.length > promptConfig.maxMessages
    ) {
      const logger = getLogger();
      logger.warn(
        `Message limit exceeded: ${promptConfig.messages.length} messages sent, but maxMessages is set to ${promptConfig.maxMessages}. Aborting request.`,
      );
      this.statelogClient?.debug("Message limit exceeded", {
        messageCount: promptConfig.messages.length,
        maxMessages: promptConfig.maxMessages,
      });
      return {
        success: false,
        error: `Message limit exceeded: ${promptConfig.messages.length} messages exceeds the maxMessages limit of ${promptConfig.maxMessages}`,
      };
    }
    return null;
  }

  /**
   * What this client can accept as attachments. Subclasses override to declare
   * more (or fewer). Checked against the messages, alongside the model's own
   * declared modalities, before any serialization runs.
   */
  protected attachmentCapabilities(): ClientAttachmentCapabilities {
    return { inputModalities: ["image", "pdf"], audioFormats: [] };
  }

  /**
   * Gate on input modalities and resolve any image/PDF/audio attachment refs
   * (path/url/bytes → base64) before the synchronous serializers run. Returns
   * the (possibly rewritten) config on success, or a Failure to surface. Shared
   * by textSync and textStream so the two paths can't diverge.
   */
  protected async prepareAttachments(
    config: SmolConfig,
  ): Promise<Result<SmolConfig>> {
    const needed = neededInputModalities(config.messages);
    if (needed.length === 0 && !messagesHaveAttachments(config.messages)) {
      return success(config);
    }

    const provider = resolveProvider(
      config.model,
      config.provider,
      config.modelData,
    );
    const capabilities = this.attachmentCapabilities();
    for (const modality of needed) {
      if (!clientSupportsAttachment(capabilities, modality)) {
        return failure(
          `${modality[0].toUpperCase()}${modality.slice(1)} input is not supported by the "${provider}" provider.`,
        );
      }
      const supported = modelSupportsInputModality(config.model, modality, config.modelData, provider);
      if (supported === false) {
        return failure(`Model ${config.model} does not support ${modality} input.`);
      }
      if (supported === undefined && MODALITIES_REQUIRING_DECLARATION.has(modality)) {
        return failure(`Model ${config.model} does not support ${modality} input.`);
      }
    }

    const maxBytes = config.attachments?.maxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    const resolved = await resolveMessageAttachments(config.messages, {
      provider,
      maxBytes,
      audioFormats: capabilities.audioFormats,
    });
    if (!resolved.success) {
      return resolved;
    }
    return success({ ...config, messages: resolved.value });
  }

  /**
   * If the entire `responseFormat` schema is unconstrained (`z.any()` /
   * `z.unknown()`), structured output is meaningless — every provider would
   * reject it and there is nothing to validate against. Strip it so the call
   * behaves exactly as if no `responseFormat` were set: no provider sends a
   * structured-output request (each gates on `config.responseFormat`), and the
   * strict parse/retry loop in `textWithRetry` is skipped, returning free text.
   * A *nested* `any` is left alone here — the schema conversion sanitizes it.
   */
  protected normalizeResponseFormat(config: SmolConfig): SmolConfig {
    if (
      config.responseFormat &&
      isUnconstrainedSchema(config.responseFormat.toJSONSchema())
    ) {
      const { responseFormat, ...rest } = config;
      return rest;
    }
    return config;
  }

  /** `config` with a reasoning effort its model accepts, so that no client
   *  has to know the levels. */
  private normalizeEffort(config: SmolConfig): SmolConfig {
    if (config.reasoningEffort === undefined) {
      return config;
    }
    const facts = this.textModelEntry(config)?.reasoning;
    return { ...config, reasoningEffort: supportedEffort(config.reasoningEffort, facts) };
  }

  async textSync(promptConfig: SmolConfig): Promise<Result<PromptResult>> {
    promptConfig = this.normalizeEffort(this.normalizeResponseFormat(promptConfig));

    const messageLimitResult = this.checkMessageLimit(promptConfig);
    if (messageLimitResult) return messageLimitResult;

    const prepared = await this.prepareAttachments(promptConfig);
    if (!prepared.success) {
      return prepared;
    }
    promptConfig = prepared.value;

    const hostedError = validateHostedTools(
      promptConfig.hostedTools,
      promptConfig.model,
      promptConfig.provider,
      promptConfig.modelData,
    );
    if (hostedError) {
      return failure(hostedError);
    }

    const choiceProblem = this.toolChoiceProblem(promptConfig);
    if (choiceProblem) {
      return failure(choiceProblem);
    }

    const deadline = startDeadline(promptConfig.timeoutMs, promptConfig.abortSignal);
    const { continue: shouldContinue, newSmolConfig } = this.checkForToolLoops({
      ...promptConfig,
      abortSignal: deadline.signal,
    });
    if (!shouldContinue) {
      return {
        success: true,
        value: { output: null, toolCalls: [], model: this.config.model },
      };
    }
    try {
      const result = await this.textWithRetry(
        newSmolConfig,
        newSmolConfig.responseFormatOptions?.numRetries ?? DEFAULT_NUM_RETRIES,
      );
      if (!result.success) {
        return result;
      }
      return success(this.finishResult(result.value, newSmolConfig));
    } catch (err) {
      const timeout = deadline.error();
      if (timeout) {
        throw timeout;
      }
      if (this.wasAborted(err, promptConfig)) {
        this.statelogClient?.debug("Request aborted or timed out", {
          reason: "Request was aborted",
          promptConfig,
        });
        return { success: false, error: "Request was aborted" };
      }
      throw err;
    }
  }

  /**
   * The tool calls with any arguments a provider sent as JSON text put back
   * as values, checked against each tool's schema (see
   * repairStringifiedArguments). A call to a tool not in `config.tools` is
   * returned as it came, as is every call when
   * `config.toolOptions.repairStringifiedArguments` is `false`.
   */
  protected repairToolCalls(toolCalls: ToolCall[], config: SmolConfig): ToolCall[] {
    if (config.toolOptions?.repairStringifiedArguments === false) {
      return toolCalls;
    }
    if (!config.tools?.length) {
      return toolCalls;
    }
    return toolCalls.map((toolCall) => {
      const tool = config.tools!.find((t) => t.name === toolCall.name);
      if (!tool) {
        return toolCall;
      }
      const { args, repairedKeys } = repairStringifiedArguments(
        toolCall.arguments,
        tool.schema,
      );
      if (repairedKeys.length === 0) {
        return toolCall;
      }
      this.statelogClient?.debug("Repaired stringified tool arguments", {
        tool: toolCall.name,
        toolCallId: toolCall.id,
        keys: repairedKeys,
      });
      return toolCall.withArguments(args);
    });
  }

  /** A stream chunk finished the same way as textSync's result. */
  private repairChunk(chunk: StreamChunk, config: SmolConfig): StreamChunk {
    if (chunk.type === "tool_call") {
      return { ...chunk, toolCall: this.repairToolCalls([chunk.toolCall], config)[0] };
    }
    if (chunk.type === "done") {
      return { ...chunk, result: this.finishResult(chunk.result, config) };
    }
    return chunk;
  }

  /** What every finished reply goes through, streamed or not: its tool
   *  calls repaired and its reasoning text filled in. */
  private finishResult(result: PromptResult, config: SmolConfig): PromptResult {
    return withReasoningText({
      ...result,
      toolCalls: this.repairToolCalls(result.toolCalls, config),
    });
  }

  checkForToolLoops(promptConfig: SmolConfig): {
    continue: boolean;
    newSmolConfig: SmolConfig;
  } {
    if (!promptConfig.toolLoopDetection?.enabled) {
      return { continue: true, newSmolConfig: promptConfig };
    }

    const toolCallCounts: Record<string, number> = {};
    const toolCallMessages = promptConfig.messages.filter(
      (m) => m.role === "tool",
    );
    for (const msg of toolCallMessages) {
      toolCallCounts[msg.name] ||= 0;
      toolCallCounts[msg.name] += 1;
    }

    for (const [toolName, count] of Object.entries(toolCallCounts)) {
      if (
        count >= promptConfig.toolLoopDetection.maxCalls &&
        !(promptConfig.toolLoopDetection.excludeTools ?? []).includes(toolName)
      ) {
        const intervention =
          promptConfig.toolLoopDetection.intervention || "remove-tool";
        const logger = getLogger();
        logger.warn(
          `Tool loop detected for tool "${toolName}" called ${count} times. Intervention: ${intervention}`,
        );
        this.statelogClient?.debug("Tool loop detected", {
          toolName,
          count,
          intervention,
        });
        switch (intervention) {
          case "remove-tool":
            const newTools = promptConfig.tools?.filter(
              (t) => t.name !== toolName,
            );
            const newSmolConfig = {
              ...promptConfig,
              tools: newTools,
              toolChoice: unforced(promptConfig.toolChoice),
            };
            return { continue: true, newSmolConfig };
          case "remove-all-tools":
            return {
              continue: true,
              newSmolConfig: { ...promptConfig, tools: [], toolChoice: unforced(promptConfig.toolChoice) },
            };
          case "throw-error":
            throw new Error(
              `Tool loop detected for tool "${toolName}". Aborting request.`,
            );
          case "halt-execution":
            return { continue: false, newSmolConfig: promptConfig };
        }
      }
    }
    return { continue: true, newSmolConfig: promptConfig };
  }

  extractResponse(
    promptConfig: SmolConfig,
    rawValue: any,
    schema: any,
    depth: number = 0,
  ): any {
    const MAX_DEPTH = 5;
    if (depth > MAX_DEPTH) {
      throw new Error("extractResponse exceeded maximum depth");
    }

    // 1. Direct match — try parsing as-is
    const direct = schema.safeParse(rawValue);

    if (direct.success) {
      return direct.data;
    } else if (promptConfig.responseFormatOptions?.allowExtraKeys) {
      const nonExtraKeyErrors = direct.error.issues.filter(
        (issue: any) => issue.code !== "unrecognized_keys",
      );
      if (nonExtraKeyErrors.length === 0) {
        // Only extra key errors — allow it through
        return rawValue;
      }
    }

    // 1.5 Look for { type: "object", properties: { response: { ... } } } pattern
    if (rawValue && typeof rawValue === "object" && rawValue.type === "object" && rawValue.properties) {
      return this.extractResponse(
        promptConfig,
        rawValue.properties,
        schema,
        depth + 1,
      );
    }

    // 2. String → try JSON.parse, then recurse
    if (typeof rawValue === "string") {
      const stripped = stripCodeFence(rawValue);
      try {
        return this.extractResponse(
          promptConfig,
          JSON.parse(stripped),
          schema,
          depth + 1,
        );
      } catch (err) {
        const logger = getLogger();
        logger.debug("extractResponse: failed to parse JSON from string", {
          error: (err as Error).message,
          rawValue: stripped,
        });
        this.statelogClient?.debug(
          "extractResponse: failed to parse JSON from string",
          { error: (err as Error).message },
        );
      }
      return rawValue;
    }

    // 3. Null/undefined/primitive — nothing to unwrap
    if (rawValue == null || typeof rawValue !== "object") {
      return rawValue;
    }

    // 4. Array — scan every element
    if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        const inner = schema.safeParse(item);
        if (inner.success) return inner.data;
      }
    }

    // 5. Object with "response" or "properties" key — unwrap
    const wrapKeys = ["response", "properties"];
    for (const key of wrapKeys) {
      if (key in rawValue) {
        const inner = schema.safeParse(rawValue[key]);
        if (inner.success) return inner.data;
      }
    }

    // 6. Shallow search — check every value of the object (own keys only)
    for (const key of Object.keys(rawValue)) {
      const inner = schema.safeParse(rawValue[key]);
      if (inner.success) return inner.data;
    }

    // 7. Wrap object with "response" and see if that matches the schema
    const wrapped = { response: rawValue };
    const wrappedParse = schema.safeParse(wrapped);
    if (wrappedParse.success) {
      return wrappedParse.data;
    }

    // 8. Nothing worked — throw error
    throw direct.error;
  }

  /**
   * One reply, asked for again up to `retries` times when a strict
   * `responseFormat` does not fit it. Each retry tells the model what was
   * wrong. The result counts what every try used.
   *
   * Three replies are returned unchecked: one that calls a tool, because only
   * the final text has to fit; a refusal, because asking again for JSON does
   * not change the answer; and any reply when the format is not strict.
   *
   * A refusal is a `content_filter` reply with text: the model's own words.
   * A filter that left no text (Gemini's `RECITATION`) gave no answer, so it
   * fails the check like any other empty reply.
   */
  async textWithRetry(
    promptConfig: SmolConfig,
    retries: number,
  ): Promise<Result<PromptResult>> {
    let config = promptConfig;
    let spent: Pick<PromptResult, "usage" | "cost"> = {};
    for (let retriesLeft = retries; ; retriesLeft--) {
      const result = await this._textSync(config);
      if (!result.success) {
        throw structuredOutputError(retries, result.error);
      }
      spent = combinedSpend(spent, result.value);
      const reply = { ...result.value, ...spent };
      const refused = reply.stopReason === "content_filter" && Boolean(reply.output);
      const unchecked =
        reply.toolCalls.length > 0 ||
        refused ||
        !config.responseFormat ||
        !config.responseFormatOptions?.strict;
      if (unchecked) {
        return success(reply);
      }
      const checked = this.checkFormat(reply, config);
      if ("output" in checked) {
        return success({ ...reply, output: checked.output });
      }
      getLogger().warn(
        `Response format validation failed (retries left: ${retriesLeft}): `,
        checked.problem,
      );
      this.statelogClient?.debug("Response format validation failed", {
        retriesLeft,
        error: checked.problem,
      });
      if (retriesLeft <= 0 || checked.askAgain === undefined) {
        throw structuredOutputError(retries, "Output did not match expected format");
      }
      config = { ...config, messages: [...config.messages, ...checked.askAgain] };
    }
  }

  /** A strict reply's output in the shape of its format, or what is wrong
   *  with it and the messages that ask the model to fix it. A reply with no
   *  text (`null`) has nothing to fix. */
  private checkFormat(
    reply: PromptResult,
    config: SmolConfig,
  ): { output: any } | { problem: string; askAgain?: Message[] } {
    const { output, commentary, phase } = reply;
    if (output === undefined) {
      return { problem: "The reply has no output.", askAgain: [returnedUndefinedMessage()] };
    }
    if (output === null) {
      return { problem: "The reply has no text." };
    }
    try {
      // Strip any ```json … ``` fence before parsing. Models (notably
      // Anthropic on the prompt-based path) routinely wrap structured
      // output in a markdown fence; feeding that straight to JSON.parse
      // throws and burns a retry. stripCodeFence is a no-op on unfenced
      // JSON, so this is safe for every provider.
      const parsed = JSON.parse(stripCodeFence(output));
      return { output: this.extractResponse(config, parsed, config.responseFormat) };
    } catch (err) {
      const problem = (err as Error).message;
      if (err instanceof z.ZodError) {
        getLogger().warn("Zod error details:", z.prettifyError(err));
      }
      return {
        problem,
        askAgain: [
          assistantMessage(output, { commentary, phase }),
          failedValidationMessage(problem),
        ],
      };
    }
  }

  /** The result of a reply read as a stream, for a request the provider
   *  takes only streamed. The stream throws on every failure, as a sync
   *  request does. */
  protected async resultOfStream(config: SmolConfig): Promise<Result<PromptResult>> {
    for await (const chunk of this._textStream(config)) {
      if (chunk.type === "done") {
        return success(chunk.result);
      }
    }
    // Not reached: the stream ends with `done` or throws. Thrown, like the
    // real failures, so a caller never sees this one in another form.
    throw new SmolError(STREAM_ENDED_EARLY);
  }

  async _textSync(promptConfig: SmolConfig): Promise<Result<PromptResult>> {
    throw new Error("Method not implemented.");
  }

  async *textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    config = this.normalizeEffort(this.normalizeResponseFormat(config));

    const messageLimitResult = this.checkMessageLimit(config);
    if (messageLimitResult) {
      yield {
        type: "error",
        error:
          messageLimitResult.success === false
            ? messageLimitResult.error
            : "Message limit exceeded",
      };
      return;
    }

    const prepared = await this.prepareAttachments(config);
    if (!prepared.success) {
      yield { type: "error", error: prepared.error };
      return;
    }
    config = prepared.value;

    const hostedError = validateHostedTools(
      config.hostedTools,
      config.model,
      config.provider,
      config.modelData,
    );
    if (hostedError) {
      yield { type: "error", error: hostedError };
      return;
    }

    const choiceProblem = this.toolChoiceProblem(config);
    if (choiceProblem) {
      yield { type: "error", error: choiceProblem };
      return;
    }

    const deadline = startDeadline(config.timeoutMs, config.abortSignal);
    const { continue: shouldContinue, newSmolConfig } = this.checkForToolLoops({
      ...config,
      abortSignal: deadline.signal,
    });
    if (!shouldContinue) {
      yield {
        type: "done",
        result: {
          output: null,
          toolCalls: [],
          model: this.config.model,
        },
      };
      return;
    }
    try {
      for await (const chunk of this._textStream(newSmolConfig)) {
        yield this.repairChunk(chunk, newSmolConfig);
      }
    } catch (err) {
      const timeout = deadline.error();
      if (timeout) {
        throw timeout;
      }
      if (this.wasAborted(err, config)) {
        this.statelogClient?.debug("Streaming request aborted or timed out", {
          reason: "Request was aborted",
          newSmolConfig,
        });
        yield { type: "timeout", error: "Request was aborted" };
      } else {
        throw err;
      }
    }
  }

  // default implementation of text stream just calls the non-streaming version and yields the result
  // clients that support streaming can override this to provide a streaming implementation
  async *_textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    const result = await this._textSync(config);
    if (result.success) {
      if (result.value.output) {
        yield { type: "text", text: result.value.output };
      }
      for (const tc of result.value.toolCalls) {
        yield { type: "tool_call", toolCall: tc };
      }
      yield { type: "done", result: result.value };
    } else {
      yield { type: "error", error: result.error };
    }
  }
}

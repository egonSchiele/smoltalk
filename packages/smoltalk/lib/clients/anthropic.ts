import { env } from "#platform";
import Anthropic from "@anthropic-ai/sdk";
import type {
  MessageParam,
  Tool,
} from "@anthropic-ai/sdk/resources/messages.js";
import { EgonLog } from "../util/logger.js";
import { ToolCall } from "../classes/ToolCall.js";
import {
  SystemMessage,
  DeveloperMessage,
  UserMessage,
  ToolMessage,
} from "../classes/message/index.js";
import { getLogger } from "../util/logger.js";
import { redactAttachments } from "../util/redact.js";
import type { ModelDataBlob } from "../modelData.js";
import {
  CostEstimate,
  PromptResult,
  Result,
  SmolClient,
  SmolConfig,
  StreamChunk,
  ThinkingBlock,
  TokenUsage,
  HostedToolResult,
  WebSearchSource,
  WebSearchCitation,
  success,
} from "../types.js";
import { WEB_SEARCH, webSearchResult, applyHostedToolCost } from "../util/hostedTools.js";
import { zodToAnthropicTool } from "../util/tool.js";
import { responseFormatToJsonSchema } from "../util/jsonSchema.js";
import { normalizeAnthropicStopReason } from "../util/stopReason.js";
import { SmolContentPolicyError, SmolOverloadedError } from "../smolError.js";
import { extractHttpErrorFields } from "../util/httpError.js";
import { providerError } from "../util/providerError.js";
import { BaseClient } from "./baseClient.js";
import {
  addStreamEvent,
  anthropicContentRecord,
  finishedBlocks,
  type StreamedBlocks,
} from "../util/anthropicReplay.js";
import { ModelName, TextModelName, getModel, isTextModel } from "../models.js";
import { Model } from "../model.js";
import { createAnthropicClient } from "../util/anthropicClient.js";
import { sdkOptions } from "../util/callerOptions.js";
import type { ReasoningEffort } from "../util/effort.js";
import { anthropicToolChoice, isForced } from "../util/toolChoice.js";
import type { ToolChange } from "../classes/message/toolChange.js";
import type { ToolSpec } from "../types.js";
import {
  anthropicSupportsToolSwitch,
  changeForDeclared,
  combineToolChanges,
  planTools,
} from "../util/hiddenTools.js";

const DEFAULT_MAX_TOKENS = 4096;

/** The most `max_tokens` the SDK sends in an unstreamed request. Above it, the
 *  SDK expects the reply to take over 10 minutes and refuses to try. (For
 *  Opus 4.0 and 4.1, which the registry does not list, its limit is 8,192.) */
const MAX_UNSTREAMED_TOKENS = 21_333;

/** The smallest thinking budget Anthropic accepts. */
const MIN_THINKING_BUDGET = 1024;

/** Tokens kept for the answer when a thinking budget meets the caller's cap:
 *  an eighth of it, and never fewer than 256. The llama.cpp plugin and
 *  Agency's MLX server use the same rule. */
function answerReserve(maxTokens: number): number {
  return Math.max(256, Math.floor(maxTokens / 8));
}

// Normalize an Anthropic message's content to a block array for merging.
// Array content is passed through; a non-empty string becomes a single text
// block; an empty string (or any other unexpected value) becomes no blocks
// (Anthropic rejects empty text blocks). Guarding non-array values keeps the
// exported merge helper from throwing on a spread if a caller passes content
// that isn't the string | block[] the type promises.
function anthropicContentToBlocks(content: string | any[]): any[] {
  if (Array.isArray(content)) {
    return content;
  }
  if (typeof content === "string" && content.length > 0) {
    return [{ type: "text", text: content }];
  }
  return [];
}

// Anthropic requires strict user/assistant turn alternation. Collapse any run of
// consecutive messages that share a role into a single message by concatenating
// their content blocks. Does not mutate the input.
export function mergeConsecutiveMessages(
  messages: MessageParam[],
): MessageParam[] {
  const merged: MessageParam[] = [];
  for (const msg of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === msg.role) {
      const content = [
        ...anthropicContentToBlocks(last.content as any),
        ...anthropicContentToBlocks(msg.content as any),
      ];
      merged[merged.length - 1] = { ...last, content } as MessageParam;
      continue;
    }
    merged.push(msg);
  }
  return merged;
}

/** The beta header that lets a request switch hidden tools on and off. */
export const TOOL_SWITCH_BETA = "mid-conversation-tool-changes-2026-07-01";

/**
 * Put a switch message after each run of user-role messages whose messages
 * carry tool changes. `merged` is `converted` after
 * `mergeConsecutiveMessages`, and `changes[i]` is the change carried by
 * `converted[i]`. A run's changes are combined in order into one switch
 * message, with every name outside `declared` left out, so the request never
 * has two switch messages in a row or names a tool it does not declare.
 * Anthropic requires the switch to follow a user message, and a merged run is
 * always followed by an assistant message or nothing.
 */
export function withToolSwitches(
  converted: MessageParam[],
  changes: (ToolChange | undefined)[],
  merged: MessageParam[],
  declared: string[],
): MessageParam[] {
  // The changes of each merged message, found by walking the same runs
  // mergeConsecutiveMessages merges.
  const runChanges: ToolChange[][] = merged.map(() => []);
  let mergedIndex = -1;
  for (let i = 0; i < converted.length; i++) {
    if (i === 0 || converted[i].role !== converted[i - 1].role) {
      mergedIndex += 1;
    }
    const change = changes[i];
    if (change && converted[i].role === "user") {
      runChanges[mergedIndex].push(change);
    }
  }
  const out: MessageParam[] = [];
  merged.forEach((message, index) => {
    out.push(message);
    const combined = combineToolChanges(runChanges[index]);
    const change = combined && changeForDeclared(combined, declared);
    if (change) {
      out.push(toolSwitchMessage(change));
    }
  });
  return out;
}

/** The fields of a usage object that hold a value. A `message_delta` sends
 *  null for what `message_start` already gave. */
function definedFields(usage: object | undefined): object {
  return Object.fromEntries(Object.entries(usage ?? {}).filter(([, value]) => value != null));
}

/** The SDK's per-request options: the abort signal, and the beta header
 *  when the request needs one. */
function requestOptions(
  signal: AbortSignal | undefined,
  betas: string[],
): { signal?: AbortSignal; headers?: Record<string, string> } {
  return {
    ...(signal && { signal }),
    ...(betas.length > 0 && { headers: { "anthropic-beta": betas.join(",") } }),
  };
}

/** A `role: "system"` message in `messages[]` that switches hidden tools on
 *  and off. The SDK's types do not have these blocks yet. */
function toolSwitchMessage(change: ToolChange): MessageParam {
  const reference = (name: string) => ({ type: "tool_reference", name });
  return {
    role: "system",
    content: [
      ...change.added.map((name) => ({ type: "tool_addition", tool: reference(name) })),
      ...change.removed.map((name) => ({ type: "tool_removal", tool: reference(name) })),
    ],
  } as unknown as MessageParam;
}

/**
 * Whether a model supports Anthropic's native structured-output request
 * (`output_config.format` with a json_schema — the direct analog of the OpenAI
 * client's `response_format`). GA on Claude 4.x+ (Opus 4.5+, Sonnet 4.5+, Haiku
 * 4.5, and the 4.6/4.7/4.8 / Sonnet 5 / Fable families). The legacy claude-3.x /
 * 2.x aliases do not support it; there we fall back to prompt-based output plus
 * the base client's fence stripping. Unknown/future model names default to
 * supported (forward-looking).
 */
export function anthropicSupportsStructuredOutput(model: string): boolean {
  return !/^claude-(?:3(?:[-.]|$)|2(?:[-.]|$)|instant(?:[-.]|$))/i.test(model);
}

/**
 * A 400 whose message is only the generic "Invalid request data", with no
 * field named, is not a malformed request. Anthropic returns it seconds into
 * generation, intermittently, for a request that succeeds unchanged on the
 * next try (seen with `output_config.format` plus tools on Opus 4.8). A real
 * validation failure always names what it rejected, e.g.
 * `messages.1.content: ...`. Treat the bare form as transient so it is retried
 * like a 5xx.
 */
export function isBareInvalidRequest(error: InstanceType<typeof Anthropic.APIError>): boolean {
  if (error.status !== 400) {
    return false;
  }
  const body = error.error as { error?: { message?: unknown } } | undefined;
  const bodyMessage = body?.error?.message;
  if (typeof bodyMessage === "string") {
    return bodyMessage.trim() === BARE_INVALID_REQUEST;
  }
  return error.message.trim() === BARE_INVALID_REQUEST;
}

const BARE_INVALID_REQUEST = "Invalid request data";

export function anthropicWebSearchEntries(hostedTools?: string[]): any[] {
  if (hostedTools && hostedTools.includes(WEB_SEARCH)) {
    return [{ type: "web_search_20250305", name: "web_search" }];
  }
  return [];
}

/** The results in a `web_search_tool_result` block. A search that failed has
 *  one error object there in place of a list. */
function searchResults(block: any): any[] {
  return Array.isArray(block.content) ? block.content : [];
}

export function parseAnthropicHostedTools(
  response: any,
  provider: string,
): HostedToolResult[] {
  const queries: string[] = [];
  const sources: WebSearchSource[] = [];
  const citations: WebSearchCitation[] = [];
  const raw: any[] = [];
  for (const block of response.content || []) {
    if (block.type === "server_tool_use" && block.name === "web_search") {
      raw.push(block);
      // input.query is always the search string; guard only against a malformed block.
      if (block.input?.query) {
        queries.push(block.input.query);
      }
    } else if (block.type === "web_search_tool_result") {
      raw.push(block);
      // content items are web_search_result entries; an error variant has no url.
      for (const r of searchResults(block)) {
        if (r && typeof r.url === "string") {
          sources.push({ url: r.url, title: r.title });
        }
      }
    } else if (block.type === "text" && Array.isArray(block.citations)) {
      for (const c of block.citations) {
        if (c && typeof c.url === "string") {
          citations.push({ url: c.url, title: c.title });
        }
      }
    }
  }
  const callCount = response.usage?.server_tool_use?.web_search_requests;
  const used = queries.length > 0 || sources.length > 0 || (callCount ?? 0) > 0;
  if (!used) {
    return [];
  }
  return [webSearchResult(provider, { queries, sources, citations, callCount, raw })];
}

type EphemeralCacheControl = { type: "ephemeral" };
type SystemBlock = {
  type: "text";
  text: string;
  cache_control?: EphemeralCacheControl;
};
type AnthropicRequestShape = {
  system: string | SystemBlock[] | undefined;
  messages: MessageParam[];
  tools: Tool[] | undefined;
};

/** Legacy thinking shape — `budget_tokens` (Haiku 4.5 and older models). */
type BudgetThinking = { type: "enabled"; budget_tokens: number; display?: "summarized" };
/** Modern thinking shape — Opus 4.6/4.7/4.8, Sonnet 4.6. */
type AdaptiveThinking = { type: "adaptive"; display?: "summarized" };
/** Turns off the thinking an adaptive model does by default. */
type NoThinking = { type: "disabled" };
type ThinkingParam = BudgetThinking | AdaptiveThinking | NoThinking;

/** `thinking` with its text asked for as a summary when the caller set
 *  `reasoningSummary`. Opus 4.7 and later models default to
 *  `display: "omitted"`, which returns thinking blocks with no text. A
 *  summary never turns thinking on: with no thinking param, only a model
 *  that thinks on every request gets one. */
function withSummarizedDisplay(
  thinking: ThinkingParam | undefined,
  reasoningSummary: boolean,
  modelAlwaysThinks: boolean,
): ThinkingParam | undefined {
  if (!reasoningSummary || thinking?.type === "disabled") {
    return thinking;
  }
  if (thinking !== undefined) {
    return { ...thinking, display: "summarized" };
  }
  if (modelAlwaysThinks) {
    return { type: "adaptive", display: "summarized" };
  }
  return undefined;
}
/**
 * Anthropic's `output_config` — carries the adaptive-thinking effort level
 * and/or a native structured-output `format` (json_schema). Both are optional
 * and independent; they are merged into one object on the request.
 */
type OutputFormat = { type: "json_schema"; schema: any };
type OutputConfig = {
  effort?: ReasoningEffort;
  format?: OutputFormat;
};

/**
 * Which thinking API a model speaks. New flagship Anthropic models (Opus 4.7+)
 * reject the legacy `{type: "enabled", budget_tokens}` form with a 400, so we
 * default unknown/unregistered models to "adaptive" (the forward-looking shape)
 * rather than the form that's being phased out.
 */
function thinkingStyleFor(
  modelName: ModelName,
  modelData?: ModelDataBlob,
): "adaptive" | "budget" {
  const model = getModel(modelName, modelData);
  if (model && isTextModel(model) && model.reasoning?.thinkingStyle) {
    return model.reasoning.thinkingStyle;
  }
  return "adaptive";
}

/** True for an adaptive model the registry says thinks on every request
 *  (`canDisable: false`), such as Opus 5.5. Sending it a thinking param
 *  turns nothing on. */
function alwaysThinks(modelName: ModelName, modelData?: ModelDataBlob): boolean {
  const model = getModel(modelName, modelData);
  if (!model || !isTextModel(model) || model.reasoning?.canDisable !== false) {
    return false;
  }
  return thinkingStyleFor(modelName, modelData) === "adaptive";
}

/**
 * Attach ephemeral cache_control breakpoints to (up to) three places:
 *   1. the last tool definition that is not hidden
 *   2. the last system block (promoting system from string to array form)
 *   3. the last block of the last user message
 *
 * Anthropic enforces minimum prefix sizes; smaller prefixes silently no-op.
 */
export function applyCacheBreakpoints(
  req: AnthropicRequestShape,
): AnthropicRequestShape {
  const cc: EphemeralCacheControl = { type: "ephemeral" };

  // Tools: mark the last tool that is not hidden. Anthropic refuses a cache
  // mark on a hidden (`defer_loading`) tool, and hidden tools come last.
  let tools = req.tools;
  const lastIdx = tools ? tools.findLastIndex((tool) => !(tool as any).defer_loading) : -1;
  if (tools && lastIdx >= 0) {
    const marked: Tool[] = [];
    for (let i = 0; i < tools.length; i++) {
      if (i === lastIdx) {
        marked.push({ ...tools[i], cache_control: cc } as Tool);
      } else {
        marked.push(tools[i]);
      }
    }
    tools = marked;
  }

  // System: promote string to array form so the last block can be marked.
  let system: string | SystemBlock[] | undefined = req.system;
  if (typeof system === "string" && system.length > 0) {
    system = [{ type: "text", text: system, cache_control: cc }];
  } else if (Array.isArray(system) && system.length > 0) {
    const lastIdx = system.length - 1;
    const marked: SystemBlock[] = [];
    for (let i = 0; i < system.length; i++) {
      if (i === lastIdx) {
        marked.push({ ...system[i], cache_control: cc });
      } else {
        marked.push(system[i]);
      }
    }
    system = marked;
  }

  // Messages: mark the last block of the last user message.
  let messages = req.messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;

    let blocks: any[];
    if (typeof m.content === "string") {
      blocks = [{ type: "text", text: m.content }];
    } else {
      blocks = [...(m.content as any[])];
    }
    if (blocks.length === 0) break;

    blocks[blocks.length - 1] = {
      ...blocks[blocks.length - 1],
      cache_control: cc,
    };

    const rebuilt: MessageParam[] = [];
    for (let j = 0; j < messages.length; j++) {
      if (j === i) {
        rebuilt.push({ ...m, content: blocks } as MessageParam);
      } else {
        rebuilt.push(messages[j]);
      }
    }
    messages = rebuilt;
    break;
  }

  return { system, messages, tools };
}

export type SmolAnthropicConfig = SmolConfig;

export class SmolAnthropic extends BaseClient implements SmolClient {
  private client: Anthropic;
  private logger: EgonLog;
  private model: Model;

  constructor(config: SmolAnthropicConfig) {
    super(config);
    const apiKey = config.apiKey?.anthropic || env("ANTHROPIC_API_KEY");
    if (!apiKey) {
      throw new Error("Anthropic API key is required for SmolAnthropic client.");
    }
    this.client = createAnthropicClient(apiKey, sdkOptions(config));
    this.logger = getLogger();
    this.model = new Model(config.model, config.provider, config.modelData);
  }

  /** The provider a thinking block records: the name this client was
   *  resolved under, so a provider registered under another name matches
   *  its own replay target. */
  private blockProvider(): string {
    return this.config.provider ?? "anthropic";
  }

  getModel(): ModelName {
    return this.model.getModel();
  }

  private calculateUsageAndCost(usageData: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    output_tokens_details?: { thinking_tokens: number } | null;
  }): { usage: TokenUsage; cost?: CostEstimate } {
    const cacheRead = usageData.cache_read_input_tokens ?? 0;
    const cacheCreation = usageData.cache_creation_input_tokens ?? 0;
    const usage: TokenUsage = {
      inputTokens: usageData.input_tokens,
      outputTokens: usageData.output_tokens,
      totalTokens:
        usageData.input_tokens +
        cacheRead +
        cacheCreation +
        usageData.output_tokens,
    };
    const thinking = usageData.output_tokens_details?.thinking_tokens ?? 0;
    if (thinking > 0) {
      usage.reasoningTokens = thinking;
    }
    if (cacheRead > 0) {
      usage.cachedInputTokens = cacheRead;
    }
    if (cacheCreation > 0) {
      usage.cacheCreationInputTokens = cacheCreation;
    }
    const cost = this.model.calculateCost(usage) ?? undefined;
    return { usage, cost };
  }

  private buildRequest(config: SmolConfig): {
    system: string | SystemBlock[] | undefined;
    messages: MessageParam[];
    tools: Tool[] | undefined;
    maxTokens: number;
    thinking: ThinkingParam | undefined;
    outputConfig: OutputConfig | undefined;
    temperature: number | undefined;
    /** The `anthropic-beta` values this request needs. */
    betas: string[];
  } {
    // Split system/developer messages out into the top-level `system` param
    const systemParts = config.messages
      .filter(
        (m) => m instanceof SystemMessage || m instanceof DeveloperMessage,
      )
      .map((m) => m.content);

    const system = systemParts.length > 0 ? systemParts.join("\n") : undefined;

    const toolPlan = planTools(config, anthropicSupportsToolSwitch(this.getModel()));

    // Convert remaining messages into Anthropic message params, keeping each
    // one's tool change when this request hides tools.
    const target = this.replayTarget(config);
    const converted: MessageParam[] = [];
    const changes: (ToolChange | undefined)[] = [];
    for (const msg of config.messages) {
      if (msg instanceof SystemMessage || msg instanceof DeveloperMessage) {
        continue;
      }

      const c = msg.toAnthropicMessage(target);
      if (c === null) continue;
      converted.push(c as MessageParam);
      changes.push(
        toolPlan.mode === "hidden" && (msg instanceof UserMessage || msg instanceof ToolMessage)
          ? msg.toolChange
          : undefined,
      );
    }

    // Anthropic requires strict user/assistant alternation — merge any run of
    // consecutive same-role messages into one (e.g. two user turns, or a user
    // turn followed by tool results, which also map to role "user").
    const merged = mergeConsecutiveMessages(converted);
    const anthropicMessages =
      toolPlan.mode === "hidden"
        ? withToolSwitches(
            converted,
            changes,
            merged,
            toolPlan.hidden.map((tool) => tool.name),
          )
        : merged;

    const toAnthropicTool = (tool: ToolSpec): Tool =>
      zodToAnthropicTool(tool.name, tool.schema, {
        description: tool.description,
      }) as Tool;
    const offered = toolPlan.mode === "hidden" ? toolPlan.front : (config.tools ?? []);
    const functionTools = offered.map(toAnthropicTool);
    const hostedEntries = anthropicWebSearchEntries(config.hostedTools);
    // Hidden tools go last, so that the cache mark, which goes on the last
    // tool that is not hidden, covers every tool before them.
    const hiddenEntries =
      toolPlan.mode === "hidden"
        ? toolPlan.hidden.map((tool) => ({ ...toAnthropicTool(tool), defer_loading: true }))
        : [];
    const allTools = [...functionTools, ...hostedEntries, ...hiddenEntries] as Tool[];
    const tools = allTools.length > 0 ? allTools : undefined;

    // Normalize the user's provider-agnostic thinking/effort config into the
    // shape this specific model accepts. Both `thinking.enabled` and
    // `reasoningEffort` are treated as a request to think.
    const {
      thinking: resolvedThinking,
      outputConfig: effortConfig,
      maxTokens,
    } = this.resolveThinking(config);
    const thinking = withSummarizedDisplay(
      resolvedThinking,
      config.reasoningSummary === true,
      alwaysThinks(this.getModel(), config.modelData ?? this.config.modelData),
    );

    // Provider-native structured output. Anthropic constrains the response to a
    // JSON schema via `output_config.format` (grammar-constrained decoding) —
    // the direct analog of the OpenAI client's `response_format` json_schema,
    // and it composes with function tools (the model may call a tool OR emit the
    // structured JSON). GA on Claude 4.x+; on the legacy claude-3.x/2.x aliases
    // it isn't available, so we omit it and let the base client's fence stripper
    // + retry recover a prompt-shaped reply.
    const format: OutputFormat | undefined =
      config.responseFormat &&
      anthropicSupportsStructuredOutput(this.getModel())
        ? { type: "json_schema", schema: responseFormatToJsonSchema(config.responseFormat) }
        : undefined;

    // Merge effort + format into one output_config (both optional, independent).
    const outputConfig: OutputConfig | undefined =
      effortConfig || format
        ? { ...effortConfig, ...(format && { format }) }
        : undefined;

    const cachingEnabled = config.caching?.enabled !== false;
    const baseRequest = { system, messages: anthropicMessages, tools };
    const finalRequest = cachingEnabled
      ? applyCacheBreakpoints(baseRequest)
      : baseRequest;

    const temperature = this.resolveTemperature(config, "anthropic", this.getModel());

    return {
      ...finalRequest,
      maxTokens,
      thinking,
      outputConfig,
      temperature,
      betas: toolPlan.mode === "hidden" ? [TOOL_SWITCH_BETA, ...this.callerBetas()] : [],
    };
  }

  /**
   * Translate `thinking` / `reasoningEffort` into the correct Anthropic
   * parameters for this model. Callers shouldn't have to know whether a model
   * speaks the legacy `budget_tokens` API or the newer adaptive + effort API —
   * that's exactly the vendor difference this package smooths over.
   */
  private resolveThinking(config: SmolConfig): {
    thinking: ThinkingParam | undefined;
    outputConfig: OutputConfig | undefined;
    maxTokens: number;
  } {
    const maxTokens = config.maxTokens ?? DEFAULT_MAX_TOKENS;
    const wantsThinking = config.thinking?.enabled === true;
    const effort = config.reasoningEffort;

    const style = thinkingStyleFor(this.getModel(), config.modelData ?? this.config.modelData);
    if (effort === "none") {
      // An older model does not think unless asked to.
      const thinking = style === "adaptive" ? ({ type: "disabled" } as const) : undefined;
      return { thinking, outputConfig: undefined, maxTokens };
    }

    if (!wantsThinking && !effort) {
      return { thinking: undefined, outputConfig: undefined, maxTokens };
    }

    if (style === "adaptive") {
      // `output_config.effort` controls depth; the budget is irrelevant here.
      return {
        thinking: { type: "adaptive" },
        outputConfig: effort ? { effort } : undefined,
        maxTokens,
      };
    }

    // Legacy budget-based thinking (Haiku 4.5 and older models).
    const reasoningBudgetMap = {
      minimal: 1024,
      low: 2048,
      medium: 5000,
      high: 10000,
      // These models list no levels, so BaseClient sends low to high.
      xhigh: 10000,
      max: 10000,
    } satisfies Record<Exclude<ReasoningEffort, "none">, number>;
    const wanted = wantsThinking
      ? (config.thinking?.budgetTokens ?? 5000)
      : reasoningBudgetMap[effort!];
    return { ...this.fitBudget(wanted, config.maxTokens), outputConfig: undefined };
  }

  /** A thinking budget that fits under `max_tokens`, as Anthropic requires.
   *  The caller's own cap is never raised: the budget comes down to leave
   *  room for an answer, and with no room for the smallest budget the model
   *  does not think. With no cap set, the answer gets the default on top of
   *  the budget. */
  private fitBudget(
    wanted: number,
    cap: number | undefined,
  ): { thinking: ThinkingParam | undefined; maxTokens: number } {
    if (cap === undefined) {
      const thinking = { type: "enabled", budget_tokens: wanted } as const;
      return { thinking, maxTokens: wanted + DEFAULT_MAX_TOKENS };
    }
    const budget_tokens = Math.min(wanted, cap - answerReserve(cap));
    if (budget_tokens < MIN_THINKING_BUDGET) {
      this.logger.warn(
        `maxTokens ${cap} leaves no room for ${this.getModel()} to think; sending the request without thinking.`,
      );
      return { thinking: undefined, maxTokens: cap };
    }
    return { thinking: { type: "enabled", budget_tokens }, maxTokens: cap };
  }

  /** The SDK reports a connection that broke partway through a stream as
   *  "Connection error.", whatever the transport said. */
  protected override isLostConnection(error: unknown): boolean {
    return (
      error instanceof Anthropic.APIConnectionError &&
      !(error instanceof Anthropic.APIConnectionTimeoutError)
    );
  }

  protected override rethrowAsSmolError(error: unknown): never {
    if (error instanceof Anthropic.APIError) {
      const http = { ...extractHttpErrorFields(error), cause: error };
      const msg = error.message.toLowerCase();
      if (
        msg.includes("content policy") ||
        msg.includes("usage policies") ||
        msg.includes("content filtering") ||
        msg.includes("violates our")
      ) {
        throw new SmolContentPolicyError(error.message, http);
      }
      if (isBareInvalidRequest(error)) {
        throw new SmolOverloadedError(error.message, http);
      }
      throw providerError(error.message, http);
    }
    throw error;
  }

  /** Anthropic refuses a forced tool call on a request with a thinking
   *  budget: "Thinking may not be enabled when tool_choice forces tool use."
   *  The adaptive models take one while they think (checked 2026-12-19 on
   *  Haiku 4.5, Sonnet 4.6 and Haiku 5.5). */
  protected override toolChoiceProblem(config: SmolConfig): string | undefined {
    const problem = super.toolChoiceProblem(config);
    if (problem !== undefined || !isForced(config.toolChoice)) {
      return problem;
    }
    if (this.resolveThinking(config).thinking?.type !== "enabled") {
      return undefined;
    }
    return `${this.getModel()} cannot be made to call a tool while it thinks. Leave out thinking and reasoningEffort, or use toolChoice "auto".`;
  }

  /** The caller's own `anthropic-beta` values. A request that sets the header
   *  for its hidden tools has to repeat them, or they would be replaced. */
  private callerBetas(): string[] {
    const headers = Object.entries(this.config.headers ?? {});
    return headers.filter(([name]) => name.toLowerCase() === "anthropic-beta").map(([, value]) => value);
  }

  protected override ownedRequestKeys(): string[] {
    return [
      "model",
      "max_tokens",
      "messages",
      "system",
      "tools",
      "thinking",
      "output_config",
      "stream",
    ];
  }

  /** The body of a request, the same streamed or not, and the beta headers
   *  it needs. */
  private requestBody(config: SmolConfig): { body: any; betas: string[] } {
    const { system, messages, tools, maxTokens, thinking, outputConfig, temperature, betas } =
      this.buildRequest(config);
    const body = {
      model: this.getModel(),
      max_tokens: maxTokens,
      messages,
      ...(system && { system }),
      ...(tools && { tools }),
      ...(tools &&
        config.toolChoice !== undefined && { tool_choice: anthropicToolChoice(config.toolChoice) }),
      ...(thinking && { thinking }),
      ...(outputConfig && { output_config: outputConfig }),
      ...(temperature !== undefined && { temperature }),
      ...this.rawAttributes(config),
    };
    return { body, betas };
  }

  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    const { body, betas } = this.requestBody(config);
    if (body.max_tokens > MAX_UNSTREAMED_TOKENS) {
      return this.resultOfStream(config);
    }

    this.logger.debug("Sending request to Anthropic:", redactAttachments(body));
    this.statelogClient?.promptRequest(body);

    const signal = this.getAbortSignal(config);
    let response;
    try {
      response = await this.client.messages.create(
        { ...body, stream: false },
        requestOptions(signal, betas),
      );
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    this.logger.debug("Response from Anthropic:", response);
    this.statelogClient?.promptResponse(response);

    let output: string | null = null;
    const toolCalls: ToolCall[] = [];
    const thinkingBlocks: ThinkingBlock[] = [];

    for (const block of response.content) {
      if (block.type === "text") {
        output = (output ?? "") + block.text;
      } else if (block.type === "tool_use") {
        toolCalls.push(
          new ToolCall(
            block.id,
            block.name,
            block.input as Record<string, any>,
          ),
        );
      } else if ((block as any).type === "thinking") {
        const b = block as any;
        thinkingBlocks.push({ text: b.thinking, signature: b.signature, provider: this.blockProvider() });
      }
    }

    const { usage, cost } = this.calculateUsageAndCost(response.usage);
    const parsed = parseAnthropicHostedTools(response, "anthropic");
    const { results: hostedToolResults, cost: finalCost } = applyHostedToolCost(
      parsed,
      cost,
      this.getModel(),
      this.config.modelData,
    );

    const rawStopReason = response.stop_reason ?? undefined;

    const result: PromptResult = {
      output,
      toolCalls,
      usage,
      cost: finalCost,
      model: this.getModel(),
      stopReason: normalizeAnthropicStopReason(rawStopReason),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }
    if (thinkingBlocks.length > 0) {
      result.thinkingBlocks = thinkingBlocks;
    }
    if (hostedToolResults.length > 0) {
      result.hostedToolResults = hostedToolResults;
    }
    const reasoningRecord = anthropicContentRecord(response.content, this.replayTarget(config));
    if (reasoningRecord !== undefined) {
      result.reasoningRecord = reasoningRecord;
    }
    return success(result);
  }

  async *_textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    const { body, betas } = this.requestBody(config);
    this.logger.debug("Sending streaming request to Anthropic:", redactAttachments(body));
    this.statelogClient?.promptRequest(body);

    const signal = this.getAbortSignal(config);
    let stream;
    try {
      stream = await this.client.messages.create(
        { ...body, stream: true },
        requestOptions(signal, betas),
      );
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    let content = "";
    // Track tool blocks by index: index -> { id, name, arguments (partial JSON) }
    const toolBlocks = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();
    // Track thinking blocks by index: index -> { text, signature }
    const thinkingBlockMap = new Map<
      number,
      { text: string; signature: string }
    >();
    // Track server-side web_search blocks by index -> partial input JSON. The
    // query streams in as input_json_delta just like a client tool call; we
    // parse it once the block stops and emit a live `web_search` chunk.
    const webSearchBlocks = new Map<
      number,
      { arguments: string; start: any }
    >();
    // Accumulated hosted-tool signal for the final `done` result (parity with
    // the non-streaming path's `hostedToolResults`): queries, sources,
    // citations, billed count, and the raw provider blocks.
    const webSearchQueries: string[] = [];
    const webSearchSources: WebSearchSource[] = [];
    const webSearchCitations: WebSearchCitation[] = [];
    const webSearchRaw: any[] = [];
    let webSearchRequests: number | undefined;
    // message_start gives the input side, message_delta the output side.
    let streamedUsage = { input_tokens: 0, output_tokens: 0 };
    let rawStopReason: string | undefined;
    // Every block as the API sent it, for the record a reply keeps when the
    // rebuild would reorder it.
    const streamedBlocks: StreamedBlocks = {};

    for await (const event of this.readStream(
      stream as unknown as AsyncIterable<any>,
      signal,
      (event) => event.type === "message_stop" || Boolean(event.delta?.stop_reason),
    )) {
      addStreamEvent(streamedBlocks, event);
      if (event.type === "message_start") {
        streamedUsage = { ...streamedUsage, ...definedFields(event.message.usage) };
      } else if (event.type === "content_block_start") {
        if (event.content_block.type === "tool_use") {
          toolBlocks.set(event.index, {
            id: event.content_block.id,
            name: event.content_block.name,
            arguments: "",
          });
        } else if (
          event.content_block.type === "server_tool_use" &&
          event.content_block.name === "web_search"
        ) {
          // Keep the start block so we can reconstruct the raw provider block
          // (with its streamed `input`) at content_block_stop.
          webSearchBlocks.set(event.index, {
            arguments: "",
            start: event.content_block,
          });
        } else if (event.content_block.type === "web_search_tool_result") {
          // Server tool results arrive whole (no deltas). Collect sources and
          // keep the raw block so the final `done` result matches _textSync.
          webSearchRaw.push(event.content_block);
          for (const r of searchResults(event.content_block)) {
            if (r && typeof r.url === "string") {
              webSearchSources.push({ url: r.url, title: r.title });
            }
          }
        } else if (event.content_block.type === "thinking") {
          thinkingBlockMap.set(event.index, { text: "", signature: "" });
        }
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta") {
          content += event.delta.text;
          yield { type: "text", text: event.delta.text };
        } else if (event.delta.type === "input_json_delta") {
          const block = toolBlocks.get(event.index);
          if (block) {
            block.arguments += event.delta.partial_json;
          }
          const searchBlock = webSearchBlocks.get(event.index);
          if (searchBlock) {
            searchBlock.arguments += event.delta.partial_json;
          }
        } else if (event.delta.type === "thinking_delta") {
          const block = thinkingBlockMap.get(event.index);
          if (block) {
            block.text += event.delta.thinking;
            yield { type: "thinking", text: event.delta.thinking };
          }
        } else if (event.delta.type === "signature_delta") {
          const block = thinkingBlockMap.get(event.index);
          if (block) {
            block.signature = event.delta.signature;
          }
        } else if (event.delta.type === "citations_delta") {
          // Citations stream in one per delta (whereas _textSync reads them
          // from the assembled text block's `citations` array). Collect any
          // with a url so the done result's hostedToolResults match sync.
          const c = event.delta.citation;
          if (c && typeof c.url === "string") {
            webSearchCitations.push({ url: c.url, title: c.title });
          }
        }
      } else if (event.type === "content_block_stop") {
        // The text went out as it came. The signature closes the block.
        const thinkingBlock = thinkingBlockMap.get(event.index);
        if (thinkingBlock) {
          yield { type: "thinking", text: "", signature: thinkingBlock.signature };
        }
        // Emit the web search query the moment its block completes, so
        // consumers see the keywords live rather than only in the final result.
        const searchBlock = webSearchBlocks.get(event.index);
        if (searchBlock) {
          // Delete first so a replayed/duplicate stop event can't emit the
          // same query twice.
          webSearchBlocks.delete(event.index);
          let input: any;
          try {
            input = JSON.parse(searchBlock.arguments || "{}");
          } catch {
            // Malformed/partial JSON — skip this block rather than throw.
          }
          // Reconstruct the raw provider block (start header + streamed input)
          // so hostedToolResults.raw matches the non-streaming shape.
          webSearchRaw.push({ ...searchBlock.start, input });
          const query = input?.query;
          if (typeof query === "string" && query.length > 0) {
            webSearchQueries.push(query);
            yield { type: "web_search", query };
          }
        }
      } else if (event.type === "message_delta") {
        if (event.delta?.stop_reason) {
          rawStopReason = event.delta.stop_reason;
        }
        streamedUsage = { ...streamedUsage, ...definedFields(event.usage) };
        // Billable web-search count, for hosted-tool cost on the done result.
        if (event.usage.server_tool_use?.web_search_requests != null) {
          webSearchRequests = event.usage.server_tool_use.web_search_requests;
        }
      }
    }

    this.logger.debug("Streaming response completed from Anthropic");
    this.statelogClient?.promptResponse({
      content,
      usage: {
        inputTokens: streamedUsage.input_tokens,
        outputTokens: streamedUsage.output_tokens,
      },
    });

    const toolCalls: ToolCall[] = [];
    for (const block of toolBlocks.values()) {
      const toolCall = new ToolCall(block.id, block.name, block.arguments);
      toolCalls.push(toolCall);
      yield { type: "tool_call", toolCall };
    }

    const thinkingBlocks: ThinkingBlock[] = Array.from(
      thinkingBlockMap.values(),
    ).map((block) => ({ ...block, provider: this.blockProvider() }));

    const { usage, cost: tokenCost } = this.calculateUsageAndCost(streamedUsage);
    let cost = tokenCost;

    // Fold hosted-tool (web search) results into the done result so the
    // streaming path reports the same `hostedToolResults` shape as _textSync.
    // The live `web_search` chunks above already surfaced the queries; this is
    // the durable record (queries + sources + citations + billed cost + raw).
    let hostedToolResults: HostedToolResult[] = [];
    const usedWebSearch =
      webSearchQueries.length > 0 ||
      webSearchSources.length > 0 ||
      (webSearchRequests ?? 0) > 0;
    if (usedWebSearch) {
      const applied = applyHostedToolCost(
        [
          webSearchResult("anthropic", {
            queries: webSearchQueries,
            sources: webSearchSources,
            citations: webSearchCitations,
            callCount: webSearchRequests,
            raw: webSearchRaw,
          }),
        ],
        cost,
        this.getModel(),
        this.config.modelData,
      );
      hostedToolResults = applied.results;
      cost = applied.cost;
    }

    const result: PromptResult = {
      output: content || null,
      toolCalls,
      ...(thinkingBlocks.length > 0 && { thinkingBlocks }),
      usage,
      cost,
      model: this.getModel(),
      stopReason: normalizeAnthropicStopReason(rawStopReason),
      ...(hostedToolResults.length > 0 && { hostedToolResults }),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }
    const finished = finishedBlocks(streamedBlocks);
    if (finished !== undefined) {
      const reasoningRecord = anthropicContentRecord(finished, this.replayTarget(config));
      if (reasoningRecord !== undefined) {
        result.reasoningRecord = reasoningRecord;
      }
    }

    yield { type: "done", result };
  }
}

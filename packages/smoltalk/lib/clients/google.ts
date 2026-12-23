import { env } from "#platform";
import { Content, FunctionCallingConfig, GenerateContentConfig, GoogleGenAI, ThinkingLevel } from "@google/genai";
import { EgonLog } from "../util/logger.js";
import { ToolCall } from "../classes/ToolCall.js";
import { getLogger } from "../util/logger.js";
import { redactAttachments } from "../util/redact.js";
import {
  PromptResult,
  Result,
  SmolClient,
  SmolConfig,
  StreamChunk,
  ThinkingBlock,
  success,
} from "../types.js";
import { zodToGoogleTool } from "../util/tool.js";
import { responseFormatToJsonSchema, constToEnum } from "../util/jsonSchema.js";
import { normalizeGoogleStopReason } from "../util/stopReason.js";
import { SmolError, SmolContentPolicyError } from "../smolError.js";
import { extractHttpErrorFields } from "../util/httpError.js";
import { providerError } from "../util/providerError.js";
import { toolsThenStructuredOutput } from "./structuredAfterTools.js";
import { callerHeaders } from "../util/callerOptions.js";
import type { ReasoningEffort } from "../util/effort.js";
import { googleToolChoice } from "../util/toolChoice.js";
import { BaseClient } from "./baseClient.js";
import { ModelName, getModelForProvider, isTextModel } from "../models.js";
import type { ModelDataBlob } from "../modelData.js";
import { CostEstimate, TokenUsage, HostedToolResult, WebSearchSource, WebSearchCitation } from "../types.js";
import { WEB_SEARCH, webSearchResult, applyHostedToolCost } from "../util/hostedTools.js";
import { Model } from "../model.js";
import type { Message } from "../classes/message/index.js";
import { createGoogleClient } from "../util/googleClient.js";

export type SmolGoogleConfig = SmolConfig;

export function googleWebSearchEntries(hostedTools?: string[]): any[] {
  if (hostedTools && hostedTools.includes(WEB_SEARCH)) {
    return [{ googleSearch: {} }];
  }
  return [];
}

/**
 * Whether a Gemini model can combine built-in tools (e.g. hosted web search)
 * with function calling in a single request. Confirmed against the live API:
 *   - Gemini 3+  : supported, but ONLY when `toolConfig
 *     .includeServerSideToolInvocations` is set ("tool call context
 *     circulation"). Without it the API 400s asking you to enable it.
 *   - Gemini 2.5 and earlier: NOT supported by any means — the raw combination
 *     400s with "Built-in tools and Function Calling cannot be combined", and
 *     the flag 400s with "Tool call context circulation is not enabled for
 *     <model>".
 * Unknown / non-versioned model names default to supported (forward-looking):
 * new models are expected to allow the combination.
 * See egonSchiele/agency-lang#495.
 */
export function geminiSupportsToolCirculation(model: string): boolean {
  const m = /^gemini-(\d+)/.exec(model);
  if (!m) return true;
  return parseInt(m[1], 10) >= 3;
}

const THINKING_LEVELS: Record<string, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
  xhigh: ThinkingLevel.XHIGH,
};

/** The thinking budget for an effort, on a model that takes a budget. Such a
 *  model lists no levels, so BaseClient sends `none`, or low to high. */
const THINKING_BUDGETS: Record<ReasoningEffort, number> = {
  none: 0,
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 16384,
  max: 16384,
};

/**
 * The thinking levels a Gemini model accepts, from its registry entry.
 * Empty for budget-based models (Gemini 2.5) and models the registry
 * doesn't know, which keep getting a thinkingBudget.
 */
export function geminiThinkingLevels(
  model: ModelName,
  modelData?: ModelDataBlob,
): readonly string[] {
  const entry = getModelForProvider("google", model, modelData);
  if (entry && isTextModel(entry) && entry.reasoning?.levels) {
    return entry.reasoning.levels;
  }
  return [];
}

// Reorder each round's tool results to match the order of the calls that
// produced them. Two documented Gemini behaviors make this necessary:
//   - A function call carries an optional `id`, and a response is paired back to
//     its call by echoing that id.
//     https://ai.google.dev/gemini-api/docs/function-calling
//   - Parts must be returned in the order received (responses in call order:
//     FC1,FC2 -> FR1,FR2), and the thought signature rides ONLY the first
//     function call of a parallel batch; omitting it 400s on Gemini 3. So part
//     order is load-bearing independent of ids.
//     https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
// Current Gemini 3 preview models are observed to emit no function-call ids, so
// on them pairing is purely positional. A caller whose results arrive in
// completion order (rather than call order) would otherwise feed tool A's answer
// to tool B and break thought-signature validation.
//
// For every assistant message that carries toolCalls, the run of ToolMessages
// immediately following it is reordered. The run ends at the first non-tool
// message: any results the caller interleaved AFTER a non-tool message are left
// where they are — moving messages across an interloper is repair, not reorder.
//   1. By id, when both the call and a response have non-empty ids (order-free,
//      takes global priority so an id match is never stolen by a name match).
//   2. By name + occurrence otherwise: the k-th response named X answers the
//      k-th call named X.
// NEVER drop a message: a response matching no call (or any surplus) is kept at
// the end of the run in its original relative order. A reorder that lost a
// message would turn a mispairing bug into a missing-result bug, which is worse.
export function reorderToolResultsForGemini(messages: Message[]): Message[] {
  const out: Message[] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    out.push(msg);

    const toolCalls =
      msg.role === "assistant" ? msg.toolCalls : undefined;
    if (!toolCalls || toolCalls.length === 0) {
      i += 1;
      continue;
    }

    // Collect the contiguous run of tool results that answers this round.
    let j = i + 1;
    const run: Message[] = [];
    while (j < messages.length && messages[j].role === "tool") {
      run.push(messages[j]);
      j += 1;
    }
    if (run.length === 0) {
      i += 1;
      continue;
    }

    out.push(...orderRunToMatchCalls(toolCalls, run));
    i = j;
  }
  return out;
}

function orderRunToMatchCalls(
  toolCalls: ToolCall[],
  run: Message[],
): Message[] {
  const used = new Array(run.length).fill(false);
  // assignment[callIndex] = index into `run`, or -1 if that call has no result.
  const assignment = new Array<number>(toolCalls.length).fill(-1);

  function runId(k: number): string {
    const m = run[k];
    if (m.role === "tool") {
      return m.tool_call_id;
    }
    return "";
  }
  function runName(k: number): string {
    const m = run[k];
    if (m.role === "tool") {
      return m.name;
    }
    return "";
  }

  // Pass 1: id pairing (both sides non-empty), global priority.
  toolCalls.forEach((call, ci) => {
    if (call.id === "") return;
    const ri = run.findIndex(
      (_r, k) => !used[k] && runId(k) !== "" && runId(k) === call.id,
    );
    if (ri !== -1) {
      assignment[ci] = ri;
      used[ri] = true;
    }
  });

  // Pass 2: name + occurrence, for calls still unmatched. findIndex takes the
  // first unused same-name response, so the k-th call named X pairs with the
  // k-th response named X.
  //
  // Garbage-in caveat: if a call and its only same-name response carry DIFFERENT
  // non-empty ids (one side lost or mangled its id), pass 1 misses and pass 2
  // pairs them by name — emitting functionCall.id != functionResponse.id in that
  // slot, which an id-pairing model would see as a contradiction. The input was
  // already inconsistent; we pair positionally rather than drop the result. Not
  // a reorder bug.
  toolCalls.forEach((call, ci) => {
    if (assignment[ci] !== -1) return;
    const ri = run.findIndex((_r, k) => !used[k] && runName(k) === call.name);
    if (ri !== -1) {
      assignment[ci] = ri;
      used[ri] = true;
    }
  });

  const ordered: Message[] = [];
  for (const ri of assignment) {
    if (ri !== -1) ordered.push(run[ri]);
  }
  // Never drop: append any unmatched/surplus responses in original order.
  for (let k = 0; k < run.length; k++) {
    if (!used[k]) ordered.push(run[k]);
  }
  return ordered;
}

export function parseGoogleHostedTools(
  result: any,
  provider: string,
  model: string,
): HostedToolResult[] {
  const queries: string[] = [];
  const sources: WebSearchSource[] = [];
  const citations: WebSearchCitation[] = [];
  const raw: any[] = [];
  for (const candidate of result.candidates || []) {
    const gm = candidate.groundingMetadata;
    // A candidate without groundingMetadata simply didn't ground — nothing to
    // extract. If no candidate grounded, this returns [] overall.
    if (!gm) {
      continue;
    }
    raw.push(gm);
    for (const q of gm.webSearchQueries || []) {
      queries.push(q);
    }
    const chunks = gm.groundingChunks || [];
    for (const c of chunks) {
      if (c.web && typeof c.web.uri === "string") {
        sources.push({ url: c.web.uri, title: c.web.title });
      }
    }
    for (const s of gm.groundingSupports || []) {
      for (const idx of s.groundingChunkIndices || []) {
        const chunk = chunks[idx];
        if (chunk && chunk.web && typeof chunk.web.uri === "string") {
          citations.push({
            url: chunk.web.uri,
            title: chunk.web.title,
            startIndex: s.segment?.startIndex,
            endIndex: s.segment?.endIndex,
          });
        }
      }
    }
  }
  if (queries.length === 0 && sources.length === 0) {
    return [];
  }
  // Gemini 2.5 Flash-Lite bills per prompt (1), Gemini 3+ per query. The
  // other 2.5 models route to Gemini 3 models and bill as they do.
  let callCount = queries.length;
  if (model.startsWith("gemini-2.5-flash-lite")) {
    callCount = 1;
  }
  return [webSearchResult(provider, { queries, sources, citations, callCount, raw })];
}

/** A function call as a stream gives it. */
type StreamedCall = {
  id: string;
  name: string;
  arguments?: Record<string, any>;
  thoughtSignature?: string;
};

/**
 * Add one streamed `functionCall` part to the reply's calls. Gemini can send
 * a call's thought signature in a later chunk: such a part repeats the call's
 * id, or has no id and no arguments, and fills in what the call is missing.
 * Any other part is a new call. Gemini 3 preview models send no ids, so two
 * calls to one tool can differ only by their arguments, or not at all.
 */
function addStreamedCall(calls: StreamedCall[], part: any): void {
  const { id = "", name = "", args } = part.functionCall;
  const { thoughtSignature } = part;
  const isLateSignature = args === undefined && Boolean(thoughtSignature);
  const earlier = calls.findLast((call) =>
    id === ""
      ? isLateSignature && call.name === name && !call.thoughtSignature
      : call.id === id,
  );
  if (earlier === undefined) {
    calls.push({ id, name, arguments: args, thoughtSignature });
    return;
  }
  earlier.arguments ??= args;
  earlier.thoughtSignature ||= thoughtSignature;
}

/** Whether a streamed chunk ends the reply. A blocked prompt gets no
 *  candidate, so it has no finish reason. */
function finishesReply(chunk: any): boolean {
  const finished = (chunk.candidates ?? []).some((candidate: any) => candidate.finishReason);
  return finished || Boolean(chunk.promptFeedback?.blockReason);
}

/** A prompt Google refuses to answer gets a reply with no candidate, which
 *  would read as an empty answer. */
function throwIfPromptBlocked(response: any): void {
  const reason = response.promptFeedback?.blockReason;
  if (reason) {
    throw new SmolContentPolicyError(`Prompt blocked by Google: ${reason}`);
  }
}

type GeneratedRequest = {
  contents: Content[];
  model: ModelName;
  config: GenerateContentConfig;
};
export class SmolGoogle extends BaseClient implements SmolClient {
  private client: GoogleGenAI;
  private logger: EgonLog;
  private model: Model;
  constructor(config: SmolGoogleConfig) {
    super(config);
    const apiKey = config.apiKey?.google || env("GEMINI_API_KEY");
    if (!apiKey) {
      throw new Error("Google API key is required for SmolGoogle client.");
    }
    this.client = createGoogleClient(apiKey, {
      headers: callerHeaders(config.headers),
      // Google counts the first request as an attempt.
      ...(config.maxRetries !== undefined && {
        retryOptions: { attempts: config.maxRetries + 1 },
      }),
    });
    this.logger = getLogger();
    this.model = new Model(config.model, config.provider, config.modelData);
  }

  getClient() {
    return this.client;
  }

  /** The provider a thinking block records: the name this client was
   *  resolved under, so a provider registered under another name matches
   *  its own replay target. */
  private blockProvider(): string {
    return this.config.provider ?? "google";
  }

  getModel(): ModelName {
    return this.model.getModel();
  }

  private calculateUsageAndCost(usageMetadata: any): {
    usage?: TokenUsage;
    cost?: CostEstimate;
  } {
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;

    if (usageMetadata) {
      const cached = usageMetadata.cachedContentTokenCount ?? 0;
      // Thinking is reported in thoughtsTokenCount, separate from
      // candidatesTokenCount, and billed at the output rate.
      const thoughts = usageMetadata.thoughtsTokenCount ?? 0;
      usage = {
        inputTokens: Math.max(
          0,
          (usageMetadata.promptTokenCount || 0) - cached,
        ),
        outputTokens: (usageMetadata.candidatesTokenCount || 0) + thoughts,
        totalTokens: usageMetadata.totalTokenCount,
      };
      if (thoughts > 0) {
        usage.reasoningTokens = thoughts;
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

  protected override ownedRequestKeys(): string[] {
    return ["model", "contents"];
  }

  private buildRequest(config: SmolConfig): GeneratedRequest {
    // Google Gemini only supports "user" and "model" roles in the contents
    // array. System and developer messages must be passed via systemInstruction.
    const systemParts: string[] = [];
    const contentMessages = config.messages.filter((msg) => {
      if (msg.role === "system" || msg.role === "developer") {
        systemParts.push(msg.content);
        return false;
      }
      return true;
    });
    // Normalize tool-result ordering before conversion: Gemini pairs each
    // functionResponse to its functionCall (by id on 3.5+, strictly by position
    // on the Gemini 3 family), so results must leave in call order regardless of
    // the order the caller supplied them. See reorderToolResultsForGemini.
    const orderedMessages = reorderToolResultsForGemini(contentMessages);
    const target = this.replayTarget(config);
    const messages = orderedMessages.map((msg) => msg.toGoogleMessage(target));

    const tools = (config.tools || []).map((tool) => {
      return zodToGoogleTool(tool.name, tool.schema, {
        description: tool.description,
      });
    });

    const genConfig: GenerateContentConfig = {};

    if (config.maxTokens !== undefined) {
      genConfig.maxOutputTokens = config.maxTokens;
    }

    const temperature = this.resolveTemperature(config, "google", this.getModel());
    if (temperature !== undefined) {
      genConfig.temperature = temperature;
    }

    if (systemParts.length > 0) {
      genConfig.systemInstruction = systemParts.join("\n");
    }

    const hostedEntries = googleWebSearchEntries(config.hostedTools);
    if (tools.length > 0 || hostedEntries.length > 0) {
      const toolGroups: any[] = [];
      if (tools.length > 0) {
        toolGroups.push({ functionDeclarations: tools });
      }
      for (const entry of hostedEntries) {
        toolGroups.push(entry);
      }
      genConfig.tools = toolGroups;
      // Combining built-in tools (hosted web search) with function calling is a
      // Gemini feature ("tool call context circulation") that must be opted
      // into via includeServerSideToolInvocations AND is only supported on
      // Gemini 3+. On older models the combination is impossible: sending the
      // flag 400s ("circulation is not enabled for <model>") and omitting it
      // 400s ("Built-in tools and Function Calling cannot be combined"). Fail
      // fast with an actionable message instead of a cryptic provider 400.
      // See egonSchiele/agency-lang#495.
      if (tools.length > 0 && hostedEntries.length > 0) {
        if (!geminiSupportsToolCirculation(this.getModel())) {
          throw new SmolError(
            `${this.getModel()} cannot use the hosted web_search tool together ` +
              `with function tools in one request. Gemini only allows combining ` +
              `built-in tools with function calling on Gemini 3+ models. Use a ` +
              `Gemini 3+ model, switch to a client-side search tool instead of ` +
              `the hosted web_search, or drop one of the two.`,
            { status: 400 },
          );
        }
        genConfig.toolConfig = {
          ...genConfig.toolConfig,
          includeServerSideToolInvocations: true,
        };
      }
    }

    if (config.toolChoice !== undefined && tools.length > 0) {
      genConfig.toolConfig = {
        ...genConfig.toolConfig,
        functionCallingConfig: googleToolChoice(config.toolChoice) as FunctionCallingConfig,
      };
    }

    if (config.responseFormat) {
      genConfig.responseMimeType = "application/json";
      // Gemini ignores `const` but honours `enum`; see constToEnum.
      genConfig.responseJsonSchema = constToEnum(responseFormatToJsonSchema(config.responseFormat));
    }

    // Gemini 3 and later take reasoningEffort as a thinkingLevel; some
    // (gemini-4-argon) reject a thinkingBudget outright.
    let thinkingLevel: ThinkingLevel | undefined;
    if (config.reasoningEffort) {
      const levels = geminiThinkingLevels(this.getModel(), config.modelData);
      if (levels.includes(config.reasoningEffort)) {
        thinkingLevel = THINKING_LEVELS[config.reasoningEffort];
      }
    }

    if (config.thinking?.enabled) {
      // Gemini only returns thought-summary parts (parts with `thought: true`,
      // which populate PromptResult.thinkingBlocks) when includeThoughts is set.
      // Without it the model still reasons, but returns only the encrypted
      // thoughtSignature on the answer part — no visible reasoning text — so
      // thinkingBlocks would come back empty.
      genConfig.thinkingConfig = {
        includeThoughts: true,
        ...(config.thinking.budgetTokens !== undefined && {
          thinkingBudget: config.thinking.budgetTokens,
        }),
      };
      // A request can't carry both a budget and a level.
      if (config.thinking.budgetTokens === undefined && thinkingLevel !== undefined) {
        genConfig.thinkingConfig.thinkingLevel = thinkingLevel;
      }
    } else if (thinkingLevel !== undefined) {
      genConfig.thinkingConfig = { thinkingLevel };
    } else if (config.reasoningEffort) {
      genConfig.thinkingConfig = { thinkingBudget: THINKING_BUDGETS[config.reasoningEffort] };
    }

    // A thinking model returns thought-summary parts only with
    // includeThoughts. A model that does not think keeps its request.
    if (config.reasoningSummary === true && this.isReasoningModel(config)) {
      genConfig.thinkingConfig = { ...genConfig.thinkingConfig, includeThoughts: true };
    }

    // Everything Google lets a caller tune is in `config`, so the caller's is
    // put under the client's instead of left out.
    const { config: rawConfig, ...raw } = this.rawAttributes(config);
    return {
      ...raw,
      contents: messages,
      model: this.getModel(),
      config: { ...rawConfig, ...genConfig },
    };
  }

  protected override rethrowAsSmolError(error: unknown): never {
    const { message } = error as Error;
    const http = { ...extractHttpErrorFields(error), cause: error };
    if (http.status === undefined) {
      // Not an answer from Google, so not an error to sort.
      throw error;
    }
    // Google says how long to wait in the text only.
    const wait = /retry in ([\d.]+)s/i.exec(message ?? "");
    throw providerError(message, {
      ...http,
      ...(wait && { retryAfterMs: Math.round(Number(wait[1]) * 1000) }),
    });
  }

  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    // Gemini refuses a request with both function tools and a JSON schema,
    // so this split is not up to `separateFromTools`.
    const splits = (config.tools?.length ?? 0) > 0 && config.responseFormat !== undefined;
    if (!splits) {
      return this.generate(config);
    }
    return toolsThenStructuredOutput({
      config,
      run: (one) => this.generate(one),
      formatConfig: (followUp) => ({ ...followUp, tools: undefined, hostedTools: undefined }),
    });
  }

  /** One unstreamed request. */
  private generate(config: SmolConfig): Promise<Result<PromptResult>> {
    const request = this.buildRequest(config);
    const signal = this.getAbortSignal(config);
    if (signal) {
      request.config = { ...request.config, abortSignal: signal };
    }
    return this.__textSync(request);
  }

  async __textSync(request: GeneratedRequest): Promise<Result<PromptResult>> {
    this.logger.debug(
      "Sending request to Google Gemini:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request as any);
    let result;
    try {
      result = await this.client.models.generateContent(request);
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    this.logger.debug(
      "Response from Google Gemini:",
      JSON.stringify(result, null, 2),
    );
    this.statelogClient?.promptResponse(result as any);

    throwIfPromptBlocked(result);
    for (const candidate of result.candidates || []) {
      const finishReason = (candidate as any).finishReason;
      if (finishReason === "SAFETY" || finishReason === "PROHIBITED_CONTENT") {
        throw new SmolContentPolicyError(
          `Content blocked by Google safety filter: ${finishReason}`,
        );
      }
    }

    const toolCalls: ToolCall[] = [];
    const thinkingBlocks: ThinkingBlock[] = [];
    let textContent = "";

    // Extract text, tool calls, and thinking blocks manually from parts
    // instead of using result.text, which logs a noisy console.warn when
    // non-text parts (like functionCall) are present in the response.
    result.candidates?.forEach((candidate) => {
      if (candidate.content && candidate.content.parts) {
        candidate.content.parts.forEach((part: any) => {
          if (part.functionCall) {
            const functionCall = part.functionCall;
            // Gemini 3 rides the thought signature on the same part as the
            // function call; capture it so it can be echoed back during tool use.
            toolCalls.push(
              // Keep functionCall.id so id-based pairing can round-trip. Do NOT
              // fall back to the name: two parallel calls to the same tool
              // would share a fake id and re-create the pairing bug at the id
              // layer.
              new ToolCall(functionCall.id || "", functionCall.name, functionCall.args ?? {}, {
                thoughtSignature: part.thoughtSignature,
              }),
            );
          } else if (part.thought) {
            // A thinking part is identified by `thought: true` — NOT merely by
            // the presence of a thoughtSignature. Gemini 3 also rides a
            // thoughtSignature on the final answer part (no `thought` flag) for
            // stateless reasoning continuity; keying on the signature alone
            // would misfile that answer text as a thinking block and leave the
            // output empty. See egonSchiele/agency-lang.
            thinkingBlocks.push({
              text: part.text || "",
              signature: part.thoughtSignature || "",
              provider: this.blockProvider(),
            });
          } else if (typeof part.text === "string") {
            textContent += part.text;
          }
        });
      }
    });

    const output = textContent || null;

    // Extract usage and calculate cost
    const { usage, cost } = this.calculateUsageAndCost(result.usageMetadata);
    const parsed = parseGoogleHostedTools(result, "google", request.model as string);
    const { results: hostedToolResults, cost: finalCost } = applyHostedToolCost(
      parsed,
      cost,
      request.model as string,
      this.config.modelData,
    );

    const rawStopReason =
      (result.candidates?.[0] as any)?.finishReason ?? undefined;

    // Return the response, updating the chat history
    const promptResult: PromptResult = {
      output,
      toolCalls,
      usage,
      cost: finalCost,
      model: request.model as ModelName,
      stopReason: normalizeGoogleStopReason(rawStopReason, toolCalls.length > 0),
    };
    if (rawStopReason) {
      promptResult.rawStopReason = rawStopReason;
    }
    if (thinkingBlocks.length > 0) {
      promptResult.thinkingBlocks = thinkingBlocks;
    }
    if (hostedToolResults.length > 0) {
      promptResult.hostedToolResults = hostedToolResults;
    }
    return success(promptResult);
  }

  async *_textStream(config: SmolConfig): AsyncGenerator<StreamChunk> {
    const signal = this.getAbortSignal(config);
    const request = this.buildRequest(config);
    if (signal) {
      request.config = { ...request.config, abortSignal: signal };
    }

    const hasTools = config.tools && config.tools.length > 0;
    const hasStructuredResponse = !!config.responseFormat;
    if (hasTools && hasStructuredResponse) {
      this.logger.warn(
        "Gemini does not support streaming responses with both tool calls and structured response formats. Response format will be ignored.",
      );
      this.statelogClient?.debug(
        "Google Gemini: streaming with tools + structured response not supported, ignoring response format",
        {},
      );
      request.config.responseMimeType = undefined;
      request.config.responseJsonSchema = undefined;
    }

    this.logger.debug(
      "Sending streaming request to Google Gemini:",
      JSON.stringify(redactAttachments(request), null, 2),
    );
    this.statelogClient?.promptRequest(request as any);

    let stream;
    try {
      stream = await this.client.models.generateContentStream(request);
    } catch (error) {
      this.rethrowAsSmolError(error);
    }

    let content = "";
    const streamedCalls: StreamedCall[] = [];
    // What a web search found, which can be spread over the last chunks.
    let grounding: object | undefined;
    const thinkingBlocks: ThinkingBlock[] = [];
    let usage: TokenUsage | undefined;
    let cost: CostEstimate | undefined;
    let rawStopReason: string | undefined;

    for await (const chunk of this.readStream(stream, signal, finishesReply)) {
      throwIfPromptBlocked(chunk);
      for (const candidate of chunk.candidates ?? []) {
        grounding = { ...grounding, ...candidate.groundingMetadata };
      }
      // Extract usage metadata from chunks
      if (chunk.usageMetadata) {
        const usageAndCost = this.calculateUsageAndCost(chunk.usageMetadata);
        usage = usageAndCost.usage;
        cost = usageAndCost.cost;
      }

      // Iterate raw parts to capture thought signatures and regular content
      for (const candidate of (chunk as any).candidates || []) {
        if (candidate?.finishReason) rawStopReason = candidate.finishReason;
        for (const part of candidate?.content?.parts || []) {
          const p = part as any;

          // Check functionCall first: Gemini 3 attaches the thought signature to
          // the same part as the function call, so a thoughtSignature-first check
          // would misfile the tool call as a thinking block and drop it.
          if (p.functionCall) {
            addStreamedCall(streamedCalls, p);
          } else if (p.thought) {
            // A thinking part is identified by `thought: true` — NOT merely by
            // the presence of a thoughtSignature. Gemini 3 also rides a
            // thoughtSignature on the final answer part (no `thought` flag) for
            // stateless reasoning continuity; keying on the signature alone
            // would misfile that answer text as a thinking block and drop it
            // from the completion. See egonSchiele/agency-lang.
            const block: ThinkingBlock = {
              text: p.text || "",
              signature: p.thoughtSignature || "",
              provider: this.blockProvider(),
            };
            thinkingBlocks.push(block);
            yield {
              type: "thinking",
              text: block.text,
              signature: block.signature,
            };
          } else if (p.text) {
            content += p.text;
            yield { type: "text", text: p.text };
          }
        }
      }
    }

    this.logger.debug("Streaming response completed from Google Gemini");
    this.statelogClient?.promptResponse({ content, usage, cost });

    // Yield tool calls
    const toolCalls: ToolCall[] = [];
    for (const tc of streamedCalls) {
      const toolCall = new ToolCall(tc.id, tc.name, tc.arguments ?? {}, {
        thoughtSignature: tc.thoughtSignature,
      });
      toolCalls.push(toolCall);
      yield { type: "tool_call", toolCall };
    }

    const { results: hostedToolResults, cost: finalCost } = applyHostedToolCost(
      parseGoogleHostedTools(
        { candidates: [{ groundingMetadata: grounding }] },
        "google",
        this.getModel(),
      ),
      cost,
      this.getModel(),
      this.config.modelData,
    );

    const result: PromptResult = {
      output: content || null,
      toolCalls,
      ...(thinkingBlocks.length > 0 && { thinkingBlocks }),
      ...(hostedToolResults.length > 0 && { hostedToolResults }),
      usage,
      cost: finalCost,
      model: request.model as ModelName,
      stopReason: normalizeGoogleStopReason(rawStopReason, toolCalls.length > 0),
    };
    if (rawStopReason) {
      result.rawStopReason = rawStopReason;
    }

    yield { type: "done", result };
  }
}

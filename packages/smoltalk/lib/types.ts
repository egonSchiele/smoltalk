export * from "./types/result.js";
export * from "./classes/message/contentParts.js";
import { LogLevel } from "./util/logger.js";
import z, { ZodType } from "zod";
import { Message } from "./classes/message/index.js";
import { ToolCall } from "./classes/ToolCall.js";
import { Model } from "./model.js";
import { ModelName } from "./models.js";
import type { ModelDataBlob } from "./modelData.js";
import { Result } from "./types/result.js";
import { TokenUsage, addTokenUsage } from "./types/tokenUsage.js";
import { CostEstimate, addCosts } from "./types/costEstimate.js";
import { StopReason } from "./types/stopReason.js";
import type { ReasoningEffort } from "./util/effort.js";
import type { ToolChoice } from "./util/toolChoice.js";
export type { ToolChoice } from "./util/toolChoice.js";
export type { ReasoningEffort } from "./util/effort.js";
export * from "./types/costEstimate.js";
export * from "./types/tokenUsage.js";
export * from "./types/stopReason.js";

/** How OpenRouter picks the company that runs the model. Each field maps
 *  to OpenRouter's `provider` request field of the same name in
 *  snake_case. Provider names are OpenRouter's slugs, e.g. "z-ai". See
 *  https://openrouter.ai/docs/features/provider-routing. */
export type OpenRouterProviderPreferences = {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allowFallbacks?: boolean;
  requireParameters?: boolean;
  dataCollection?: "allow" | "deny";
  sort?: "price" | "throughput" | "latency";
  quantizations?: string[];
};

/** One function the model can call. */
export type ToolSpec = {
  name: string;
  description?: string;
  schema: ZodType;
};

export type OpenRouterOptions = {
  provider?: OpenRouterProviderPreferences;
};

export type SmolConfig = {
  /** The model to use. */
  model: ModelName;

  /** Override the provider for the given model (e.g., use a custom endpoint for an OpenAI-compatible model). */
  provider?: string;

  /** API keys, nested by provider. Each key falls back to its conventional env var
   *  if unset (e.g. apiKey.openAi → OPENAI_API_KEY). */
  apiKey?: {
    openAi?: string;
    /** A ChatGPT access token for the `openai-subscription` provider
     *  (OPENAI_SUBSCRIPTION_TOKEN). Never falls back to OPENAI_API_KEY. */
    openAiSubscription?: string;
    google?: string;
    anthropic?: string;
    ollama?: string;
    openRouter?: string;
    deepInfra?: string;
    liteLlm?: string;
    openAiCompat?: string;
    groq?: string;
    /** Arbitrary provider names, for keys targeting a custom-registered provider
     *  (e.g. registerProvider("acme", ...)), keyed by the exact registered name. */
    [provider: string]: string | undefined;
  };

  /** Custom base URLs, nested by provider. Defaults are baked in where applicable
   *  (e.g. openrouter, deepinfra); litellm and openai-compat require an explicit URL. */
  baseUrl?: {
    /** Host URL for the Ollama server. Defaults to http://localhost:11434 (or $OLLAMA_HOST). */
    ollama?: string;
    openRouter?: string;
    deepInfra?: string;
    liteLlm?: string;
    openAiCompat?: string;
    /** The MLX server started by `mlx_lm.server` (or `agency local serve`). Defaults to http://127.0.0.1:8080/v1 (or $MLX_BASE_URL). */
    mlx?: string;
  };

  /** Log level for internal debug logging. */
  logLevel?: LogLevel;

  /** Configuration for Statelog observability/tracing integration. */
  statelog?: Partial<{
    host: string;
    projectId: string;
    traceId: string;
    debugMode: boolean;
    apiKey: string;
  }>;

  /** Arbitrary metadata passed to custom model providers. */
  metadata?: Record<string, any>;

  /** Options for image/PDF attachments on user messages. */
  attachments?: {
    /** Max resolved attachment size in bytes. Default 20 MB. Over → Failure. */
    maxBytes?: number;
  };

  /** Refreshed model/hosted-tool data (from refreshModels) to layer over the baked-in registry for this call. */
  modelData?: ModelDataBlob;

  // ── Per-call fields ─────────────────────────────────────────────────

  /** The conversation messages to send to the model. */
  messages: Message[];

  /** Tools (functions) the model can call. */
  tools?: ToolSpec[];

  /** Tools declared hidden: sent to the provider, but the model cannot see
   *  or call one until a message's `toolChange` switches it on. A tool in
   *  both `tools` and this list is sent hidden. A client or model with no
   *  hidden tools ignores this list and every `toolChange`, and sends
   *  `tools` as usual. See `supportsHiddenTools`. */
  hiddenTools?: ToolSpec[];

  /** Provider hosted tools (server-side) to enable for this call, by capability
   *  name (catalog category), e.g. ["web_search"]. Distinct from `tools`
   *  (client functions) — hosted tools run server-side and can't be intercepted. */
  hostedTools?: string[];

  /** Whether the model may, must or must not call a tool. Defaults to the
   *  provider's own choice, which is `"auto"`. Some Claude models refuse to
   *  be made to call one, as does an older one with thinking on, and the call
   *  then fails before it is sent. Ollama cannot be made to either, so it
   *  treats a forced choice as `"auto"`. The llama.cpp and WebLLM plugins do
   *  not read this option. */
  toolChoice?: ToolChoice;

  /** OpenRouter-only request options. Other providers ignore them. */
  openRouter?: OpenRouterOptions;

  /** Maximum number of tokens the model can generate in its response. */
  maxTokens?: number;

  /** Sampling temperature (0-2). Left out, with a warning, for a model the
   *  registry says refuses one. */
  temperature?: number;

  /** Whether the model can call multiple tools in a single turn. (OpenAI only, both APIs) */
  parallelToolCalls?: boolean;

  /** A Zod schema to constrain the model's output to structured JSON matching the schema. */
  responseFormat?: ZodType;

  /** If true, returns an AsyncGenerator of StreamChunks instead of a single result. */
  stream?: boolean;

  /** Enable extended thinking / thought signatures. (Anthropic and Google only) */
  thinking?: {
    enabled: boolean;
    budgetTokens?: number;
  };

  /** Prompt caching. Currently used by Anthropic and by `anthropic/` models through OpenRouter; OpenAI/Google cache automatically. Defaults to enabled. */
  caching?: {
    enabled?: boolean;
  };

  /** Provider-agnostic reasoning effort level. A level the model does not
   *  have becomes the nearest one it has. */
  reasoningEffort?: ReasoningEffort;

  /** Ask the provider for a summary of the model's reasoning, returned in
   *  `PromptResult.reasoning`. Ignored by providers that cannot return one.
   *  Never turns thinking on. */
  reasoningSummary?: boolean;

  /** Send each assistant message's reasoning record back to the model that
   *  produced it. Defaults to true. False never removes Anthropic or Google
   *  thinking blocks, which those providers require during tool use. */
  replayReasoning?: boolean;

  /** Ask for the probability of each generated token. `top` is how many
   *  alternatives to return per token, 0 or absent for none. Honoured by
   *  OpenAI (both APIs); other providers ignore it. */
  logprobs?: { top?: number };

  responseFormatOptions?: Partial<{
    name: string;
    strict: boolean;
    numRetries: number;
    allowExtraKeys: boolean;
    /** Local providers (`mlx`, `llama-cpp`) cannot enforce a schema on a
     *  request that carries tools, so a call with both is made as two
     *  requests: the tool round first, then the reply in the schema. Set
     *  this to `false` to send one request and leave the schema unenforced.
     *  Defaults to `true`. Google always makes two requests. */
    separateFromTools: boolean;
  }>;

  /** Provider-specific request fields smoltalk has no option for, such as
   *  `top_k`. A field smoltalk builds itself, such as the model or the
   *  messages, is left out with a warning. */
  rawAttributes?: Record<string, any>;

  /** Extra HTTP headers for the provider, such as a gateway's. They cannot
   *  replace the credential, which comes from `apiKey`. */
  headers?: Record<string, string>;

  /** If set, returns a failure when the number of messages exceeds this limit. */
  maxMessages?: number;

  /** An AbortSignal for cancelling the request. */
  abortSignal?: AbortSignal;

  /** The longest the call may take, in milliseconds, from start to finish:
   *  retries and the whole of a streamed reply included. Past it the call
   *  throws a `SmolTimeoutError`. Unset, each provider's SDK has its own. */
  timeoutMs?: number;

  /** How many times the provider's SDK sends a request again after a
   *  connection error, a rate limit or a server error. Unset, each SDK has
   *  its own default; `openai-subscription` does not retry. Ollama's SDK
   *  never does. Not the same as `responseFormatOptions.numRetries`. */
  maxRetries?: number;

  /** Define behavior if too many repeated tool calls are detected (loop prevention). */
  toolLoopDetection?: ToolLoopDetection;

  /** Options for how tool calls coming back from the model are handled. */
  toolOptions?: ToolOptions;
};

export type ToolOptions = {
  /** Some endpoints send every tool argument as JSON text (`timeout: "30"`,
   *  `headers: "{}"`). When `true`, each tool call's arguments are checked
   *  against the tool's zod schema and any rejected string that parses as
   *  JSON is replaced by its value, kept only if the whole set then fits.
   *  Set to `false` to pass arguments through exactly as the provider sent
   *  them. Defaults to `true`. */
  repairStringifiedArguments?: boolean;
};

export type ToolLoopDetection = {
  enabled: boolean;
  maxCalls: number;
  intervention?:
    | "remove-tool"
    | "remove-all-tools"
    | "throw-error"
    | "halt-execution";
  excludeTools?: string[];
};

export type WebSearchSource = {
  url: string;
  title?: string;
  snippet?: string;
};

export type WebSearchCitation = {
  url: string;
  title?: string;
  startIndex?: number;
  endIndex?: number;
};

export type HostedToolResult = {
  tool: string; // capability name (catalog category), e.g. "web_search"
  provider: string;
  queries?: string[];
  sources?: WebSearchSource[];
  citations?: WebSearchCitation[];
  callCount?: number; // billable operations the provider reported
  estimatedCost?: number; // USD; callCount x catalog price; undefined if not derivable
  raw?: unknown; // provider payload, unnormalized (escape hatch)
};

export const MessagePhaseSchema = z.enum(["commentary", "final_answer"]);

/** OpenAI's label for an assistant message: a progress note, or the answer. */
export type MessagePhase = z.infer<typeof MessagePhaseSchema>;

export type PromptResult = {
  output: string | null;
  /** Progress notes the model wrote before its answer, in order, as it
   *  wrote them: with a `responseFormat` each may be JSON too. Set only when
   *  `output` leaves them out. To send them back to the model, give them and
   *  `phase` to the assistant message made from `output`. OpenAI's Responses
   *  API only. */
  commentary?: string[];
  /** What OpenAI labeled the message in `output`: `commentary` when the reply
   *  was only notes, such as one beside a tool call. Absent when the provider
   *  sent no label. */
  phase?: MessagePhase;
  toolCalls: ToolCall[];
  thinkingBlocks?: ThinkingBlock[];
  /** Per-token log probabilities, when the call asked for them and the
   *  provider returned them. Absent otherwise. */
  logprobs?: TokenLogprob[];
  usage?: TokenUsage;
  cost?: CostEstimate;
  model?: ModelName;
  hostedToolResults?: HostedToolResult[];
  /** Normalized reason the turn ended, unified across providers. */
  stopReason?: StopReason;
  /** The untouched provider finish/stop-reason value (e.g. `end_turn`, `MAX_TOKENS`). */
  rawStopReason?: string;
  /** Whatever the provider returned beyond the text, for callers that want
   *  it on the assistant message. A decision model puts its full answers
   *  with probabilities here. */
  rawData?: unknown;
  /** The company that ran the model, when the call went through a router
   *  such as OpenRouter, e.g. "OpenInference". Absent otherwise. */
  servedBy?: string;
  /** The reasoning text, for logs. `reasoningRecord` is the form that can be
   *  sent back. Absent when the provider sent none. */
  reasoning?: string;
  /** The reasoning in the form that goes back to the model that produced
   *  it. Absent when the provider sent none. */
  reasoningRecord?: ReasoningRecord;
};

/** What two requests used together, for a reply that took both. A field
 *  neither of them has stays absent, so an unknown price is never $0. */
export function combinedSpend(
  first: Pick<PromptResult, "usage" | "cost">,
  second: Pick<PromptResult, "usage" | "cost">,
): Pick<PromptResult, "usage" | "cost"> {
  return {
    usage: first.usage || second.usage ? addTokenUsage(first.usage, second.usage) : undefined,
    cost: first.cost || second.cost ? addCosts(first.cost, second.cost) : undefined,
  };
}

export function promptResult({
  output,
  commentary,
  phase,
  toolCalls,
  thinkingBlocks,
  logprobs,
  usage,
  cost,
  model,
  hostedToolResults,
  stopReason,
  rawStopReason,
  rawData,
  servedBy,
  reasoning,
  reasoningRecord,
}: Partial<PromptResult>): PromptResult {
  return {
    output: output || null,
    commentary,
    phase,
    toolCalls: toolCalls || [],
    thinkingBlocks: thinkingBlocks,
    logprobs,
    usage,
    cost,
    model,
    hostedToolResults,
    stopReason,
    rawStopReason,
    rawData,
    ...(servedBy !== undefined && { servedBy }),
    ...(reasoning !== undefined && { reasoning }),
    ...(reasoningRecord !== undefined && { reasoningRecord }),
  };
}

export type StreamChunk =
  | { type: "text"; text: string }
  /** Text of a progress note, as it is written. Sent when the provider has
   *  labeled the message by then; text it labels later comes as `text`. The
   *  `done` result is right either way. A reply of only notes has them in
   *  that result's `output`. */
  | { type: "commentary"; text: string }
  /** Reasoning as the model writes it: several chunks for one block. A
   *  `signature` comes on a block's last chunk, whose text may be empty. The
   *  `done` result has each block whole in `thinkingBlocks`. */
  | { type: "thinking"; text: string; signature?: string }
  | { type: "tool_call"; toolCall: ToolCall }
  /** A provider-run web search (server-side tool). Emitted the moment a
   *  search block completes, so consumers can surface the query live. One
   *  chunk per search; a turn may emit several. The same queries also appear
   *  in the final `done` result's `hostedToolResults`. */
  | { type: "web_search"; query: string }
  | { type: "done"; result: PromptResult }
  | { type: "error"; error: string }
  /** The caller's `abortSignal` fired, whatever fired it. Despite the name,
   *  this is not what `timeoutMs` gives: a call that passes it throws a
   *  `SmolTimeoutError`, so that a caller can retry one and not the other. */
  | { type: "timeout"; error: string };

export interface SmolClient {
  text(
    config: SmolConfig,
  ): Promise<Result<PromptResult>> | AsyncGenerator<StreamChunk>;
  textSync(config: SmolConfig): Promise<Result<PromptResult>>;
  _textSync(config: SmolConfig): Promise<Result<PromptResult>>;
  textStream(config: SmolConfig): AsyncGenerator<StreamChunk>;
  _textStream(config: SmolConfig): AsyncGenerator<StreamChunk>;
}

/** Loose variant of SmolConfig for `getClient()` — messages are not required at construction time. */
export type SmolClientConfig = Omit<SmolConfig, "messages"> & {
  messages?: Message[];
};

export type ModelLike = ModelName | Model;

export type ThinkingBlock = {
  text: string;
  signature: string;
  /** The provider that made the block, "anthropic" or "google". Absent on a
   *  block saved before the field existed; such a block is always sent. */
  provider?: string;
};

export const ThinkingBlockSchema = z.object({
  text: z.string(),
  signature: z.string(),
  provider: z.string().optional(),
});

/** How a reasoning record goes back: in the chat field it arrived in, as
 *  Responses input items, or as a Responses or Anthropic reply's whole list. */
export type ReasoningFormat =
  | "reasoning"
  | "reasoning_content"
  | "responsesItems"
  | "responsesOutput"
  | "anthropicContent";

/** One Responses `reasoning` item, and the `call_id` of the function call
 *  that followed it, or "message" when the reply's text followed it. */
export type ResponsesReasoningEntry = {
  item: unknown;
  followedBy: string;
};

/** Reasoning a model returned, kept so it can go back to the same model. */
export type ReasoningRecord = {
  /** The smoltalk provider that produced it, as `getClient` names it:
   *  "openrouter", "openai-compat", ... */
  provider: string;
  /** The model the request named. */
  model: string;
  /** The reasoning text, when the text is what goes back. Empty when
   *  `details` or `responsesItems` hold the reasoning, so it is stored once. */
  text: string;
  format: ReasoningFormat;
  /** OpenRouter's `reasoning_details`, one merged entry per `index`, sent
   *  back unchanged. */
  details?: unknown[];
  /** The Responses `reasoning` items, each with the item that followed it. */
  responsesItems?: ResponsesReasoningEntry[];
  /** A Responses reply's `output`, in order. Kept only for a reply that
   *  searched the web, whose searches the message has no field for. */
  responsesOutput?: unknown[];
  /** An Anthropic reply's content blocks, in order, as the API sent them.
   *  Kept only when the rebuild from thinking blocks, text and tool calls
   *  would not match what the API sent. */
  anthropicContent?: unknown[];
};

export const ReasoningRecordSchema: z.ZodType<ReasoningRecord> = z.object({
  provider: z.string(),
  model: z.string(),
  text: z.string(),
  format: z.enum(["reasoning", "reasoning_content", "responsesItems", "responsesOutput", "anthropicContent"]),
  details: z.array(z.unknown()).optional(),
  responsesItems: z
    .array(z.object({ item: z.unknown(), followedBy: z.string() }))
    .optional(),
  responsesOutput: z.array(z.unknown()).optional(),
  anthropicContent: z.array(z.unknown()).optional(),
}) as z.ZodType<ReasoningRecord>;

/** A token the model could have produced at a position, and the log of
 *  its probability. */
export type TokenAlternative = { token: string; logprob: number };

const TokenAlternativeSchema = z.object({
  token: z.string(),
  logprob: z.number(),
});

/** One generated token and the log of its probability. `top` holds the
 *  most likely alternatives at that position when the call asked for them. */
export type TokenLogprob = {
  token: string;
  logprob: number;
  top?: TokenAlternative[];
};

export const TokenLogprobSchema = z.object({
  token: z.string(),
  logprob: z.number(),
  top: z.array(TokenAlternativeSchema).optional(),
});

import type { ClientOptions } from "openai";
import { SmolOpenAiResponses } from "./openaiResponses.js";
import {
  CostEstimate,
  PromptResult,
  Result,
  SmolConfig,
  TokenUsage,
} from "../types.js";
import {
  SmolError,
  SmolOverloadedError,
  SmolQuotaError,
  type SmolErrorOptions,
} from "../smolError.js";
import { resolveApiKey } from "../util/provider.js";
import { getLogger } from "../util/logger.js";

/** The only address a subscription token is sent to. The environment's
 *  `OPENAI_BASE_URL` never applies. */
export const OPENAI_SUBSCRIPTION_BASE_URL = "https://api.openai.com/v1";

/** What a subscription client says when it has no token. */
export const OPENAI_SUBSCRIPTION_TOKEN_MISSING =
  "No ChatGPT access token provided. Please provide one in the config using apiKey.openAiSubscription, or set the OPENAI_SUBSCRIPTION_TOKEN environment variable.";

/** The plan's own error codes. The workplace limit is not in OpenAI's docs,
 *  but other clients of this route handle it. The last two mean "try later",
 *  and can come partway through a stream, where there is no status to say
 *  so. https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery */
const PLAN_ERRORS: Record<string, typeof SmolQuotaError | typeof SmolOverloadedError | undefined> = {
  subscription_sharing_usage_limit_exceeded: SmolQuotaError,
  subscription_sharing_workplace_individual_usage_limit_exceeded: SmolQuotaError,
  subscription_sharing_usage_unavailable: SmolOverloadedError,
  subscription_sharing_user_unavailable: SmolOverloadedError,
};

/** Fields already warned about. `text()` builds a new client for every
 *  call, so the record is kept for the process: a caller that sets
 *  `maxTokens` on every call is told once. */
const warnedFields: string[] = [];

/** Request fields the subscription route refuses (OpenAI's preview
 *  limitations for ChatGPT plan usage). Each is left out of the request,
 *  with one warning per process. `include` is not on OpenAI's list, so
 *  logprobs still go out without `top_logprobs`, and so does
 *  `reasoning.encrypted_content`. */
export const OPENAI_SUBSCRIPTION_REFUSED_FIELDS = [
  "background",
  "conversation",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "multi_agent",
  "previous_response_id",
  "prompt",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
];

/**
 * OpenAI's Responses API paid from a user's ChatGPT plan instead of an API
 * key ("ChatGPT plan usage" in Sign in with ChatGPT).
 *
 * - Credential: the user's OAuth access token, from `apiKey.openAiSubscription`
 *   or `OPENAI_SUBSCRIPTION_TOKEN`. Never `OPENAI_API_KEY`. Getting and
 *   refreshing the token is the caller's job.
 * - Address: always `https://api.openai.com/v1`, with no organization,
 *   project or admin key from the environment.
 * - Request: `store: false`, every call streamed, and the fields the route
 *   refuses left out (see `OPENAI_SUBSCRIPTION_REFUSED_FIELDS`).
 * - Cost: none. The plan or the user's ChatGPT credits pay, and no response
 *   says which. Token counts are kept.
 * - A used-up plan (`subscription_sharing_usage_limit_exceeded`) is a
 *   `SmolQuotaError`.
 */
export class SmolOpenAiSubscription extends SmolOpenAiResponses {
  protected clientOptions(config: SmolConfig): ClientOptions {
    const apiKey = resolveApiKey("openai-subscription", config);
    if (!apiKey) {
      throw new SmolError(OPENAI_SUBSCRIPTION_TOKEN_MISSING);
    }
    return {
      apiKey,
      baseURL: OPENAI_SUBSCRIPTION_BASE_URL,
      organization: null,
      project: null,
      adminAPIKey: null,
      // As in OpenAI's own sample. The SDK would send a used-up plan's
      // request three times.
      maxRetries: config.maxRetries ?? 0,
    };
  }

  protected buildRequest(config: SmolConfig) {
    const request = super.buildRequest(config);
    for (const field of OPENAI_SUBSCRIPTION_REFUSED_FIELDS) {
      if (field in request) {
        delete request[field];
        this.warnDropped(field);
      }
    }
    request.store = false;
    return request;
  }

  /** The route takes only streamed requests, so a sync call streams and
   *  returns the finished reply. The stream throws on every failure, as
   *  the parent's sync path does. */
  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    return this.resultOfStream(config);
  }

  /** Token counts only: there is no price to report. */
  protected calculateUsageAndCost(usageData: any): {
    usage?: TokenUsage;
    cost?: CostEstimate;
  } {
    return { usage: super.calculateUsageAndCost(usageData).usage };
  }

  protected smolErrorForCode(message: string, options: SmolErrorOptions): SmolError {
    const ErrorClass = options.code === undefined ? undefined : PLAN_ERRORS[options.code];
    if (ErrorClass !== undefined) {
      return new ErrorClass(message, options);
    }
    return super.smolErrorForCode(message, options);
  }

  private warnDropped(field: string): void {
    if (warnedFields.includes(field)) {
      return;
    }
    warnedFields.push(field);
    getLogger().warn(
      `openai-subscription does not accept ${field}; leaving it out of the request.`,
    );
  }
}

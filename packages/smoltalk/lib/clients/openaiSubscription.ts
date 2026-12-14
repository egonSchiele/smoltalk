import type { ClientOptions } from "openai";
import { SmolOpenAiResponses } from "./openaiResponses.js";
import {
  CostEstimate,
  PromptResult,
  Result,
  SmolConfig,
  TokenUsage,
  failure,
  success,
} from "../types.js";
import { SmolError, SmolQuotaError, type SmolErrorOptions } from "../smolError.js";
import { resolveApiKey } from "../util/provider.js";
import { getLogger } from "../util/logger.js";

/** The only address a subscription token is sent to. The environment's
 *  `OPENAI_BASE_URL` never applies. */
export const OPENAI_SUBSCRIPTION_BASE_URL = "https://api.openai.com/v1";

/** Request fields the subscription route refuses (OpenAI's preview
 *  limitations for ChatGPT plan usage). Each is left out of the request,
 *  with one warning per client. */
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
  private warnedFields: string[] = [];

  protected clientOptions(config: SmolConfig): ClientOptions {
    const apiKey = resolveApiKey("openai-subscription", config);
    if (!apiKey) {
      throw new SmolError(
        "openai-subscription: a ChatGPT access token is required (config.apiKey.openAiSubscription or OPENAI_SUBSCRIPTION_TOKEN).",
      );
    }
    return {
      apiKey,
      baseURL: OPENAI_SUBSCRIPTION_BASE_URL,
      organization: null,
      project: null,
      adminAPIKey: null,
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
   *  returns the finished reply. */
  async _textSync(config: SmolConfig): Promise<Result<PromptResult>> {
    for await (const chunk of this._textStream(config)) {
      if (chunk.type === "done") {
        return success(chunk.result);
      }
    }
    return failure("The response stream ended before the response finished.");
  }

  /** Token counts only: there is no price to report. */
  protected calculateUsageAndCost(usageData: any): {
    usage?: TokenUsage;
    cost?: CostEstimate;
  } {
    return { usage: super.calculateUsageAndCost(usageData).usage };
  }

  protected smolErrorForCode(message: string, options: SmolErrorOptions): SmolError {
    if (options.code === "subscription_sharing_usage_limit_exceeded") {
      return new SmolQuotaError(message, options);
    }
    return super.smolErrorForCode(message, options);
  }

  private warnDropped(field: string): void {
    if (this.warnedFields.includes(field)) {
      return;
    }
    this.warnedFields.push(field);
    getLogger().warn(
      `openai-subscription does not accept ${field}; leaving it out of the request.`,
    );
  }
}

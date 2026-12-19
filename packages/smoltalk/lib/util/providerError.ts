import {
  SmolContentPolicyError,
  SmolContextWindowExceededError,
  SmolError,
  SmolQuotaError,
  SmolTimeoutError,
  smolErrorForStatus,
  type SmolErrorOptions,
} from "../smolError.js";

type ErrorClass = new (message: string, options?: SmolErrorOptions) => SmolError;

/** A provider's error codes, for the ones that have them. */
const BY_CODE: Record<string, ErrorClass> = {
  context_length_exceeded: SmolContextWindowExceededError,
  content_policy_violation: SmolContentPolicyError,
  insufficient_quota: SmolQuotaError,
};

/** What providers say when the account has no credit left. */
const NO_CREDIT = [/credit balance is too low/i, /insufficient credits/i];

/** What providers say when the prompt does not fit the model. Each pattern
 *  is about the prompt: a message about an output limit, or about tokens
 *  per minute, must not match. */
const PROMPT_TOO_LONG = [
  /prompt is too long/i,
  /too many tokens/i,
  /context (length|window)/i,
  /input token count.*exceeds/i,
  /reduce the length of the (messages|prompt)/i,
];

/**
 * The SmolError that fits a provider's error, for every client. The code
 * decides first, then what the status settles, then the message.
 *
 * A 429 is never a prompt that is too long, whatever it says: Gemini's
 * message for a per-minute limit names a token count and a limit.
 */
export function providerError(message: string, options: SmolErrorOptions = {}): SmolError {
  const byCode = options.code !== undefined && Object.hasOwn(BY_CODE, options.code);
  if (byCode) {
    return new BY_CODE[options.code!](message, options);
  }
  if (options.status === 402 || NO_CREDIT.some((pattern) => pattern.test(message))) {
    return new SmolQuotaError(message, options);
  }
  if (options.status === undefined && /timed out/i.test(message)) {
    return new SmolTimeoutError(message, options);
  }
  if (options.status !== 429 && PROMPT_TOO_LONG.some((pattern) => pattern.test(message))) {
    return new SmolContextWindowExceededError(message, options);
  }
  return smolErrorForStatus(message, options);
}

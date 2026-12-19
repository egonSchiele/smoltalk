// What a caller may add to a request beyond smoltalk's own options, and what
// is left out of it: request fields smoltalk builds, and headers that carry
// the credential.

import type { SmolConfig } from "../types.js";
import { getLogger } from "./logger.js";
import { sanitizeAttributes } from "./util.js";

/** Warnings already given. `text()` builds a new client for every call, so
 *  the record is kept for the process: each is given once. */
const given: string[] = [];

function warnOnce(message: string): void {
  if (given.includes(message)) {
    return;
  }
  given.push(message);
  getLogger().warn(message);
}

/** `rawAttributes` without the fields named in `owned`, which the client
 *  builds itself from the caller's options. */
export function unownedAttributes(
  rawAttributes: Record<string, any> | undefined,
  owned: readonly string[],
): Record<string, any> {
  const entries = Object.entries(sanitizeAttributes(rawAttributes)).filter(([key]) => {
    if (!owned.includes(key)) {
      return true;
    }
    warnOnce(`rawAttributes cannot set "${key}": smoltalk builds that field. Leaving it out.`);
    return false;
  });
  return Object.fromEntries(entries);
}

/** Headers each provider reads its credential from. */
const CREDENTIAL_HEADERS = ["authorization", "x-api-key", "x-goog-api-key", "api-key"];

/** The caller's extra headers, without any that would replace the
 *  credential: that comes from `apiKey` only. */
export function callerHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const entries = Object.entries(headers ?? {}).filter(([name]) => {
    if (!CREDENTIAL_HEADERS.includes(name.toLowerCase())) {
      return true;
    }
    warnOnce(`headers cannot set "${name}": the credential comes from apiKey. Leaving it out.`);
    return false;
  });
  return Object.fromEntries(entries);
}

/** The OpenAI and Anthropic SDKs' options for how a request is sent. The
 *  SDK's own time limit, 10 minutes, would cut a longer `timeoutMs` short. */
export function sdkOptions(config: SmolConfig): {
  defaultHeaders: Record<string, string>;
  timeout?: number;
  maxRetries?: number;
} {
  return {
    defaultHeaders: callerHeaders(config.headers),
    ...(config.timeoutMs !== undefined && { timeout: config.timeoutMs }),
    ...(config.maxRetries !== undefined && { maxRetries: config.maxRetries }),
  };
}

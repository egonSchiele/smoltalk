import Anthropic from "@anthropic-ai/sdk";

/**
 * Every Anthropic request goes through this client. @anthropic-ai/sdk 1.x
 * defaults to API version 2026-10-21, which returns a 400 for temperature,
 * top_p and top_k, even at their default values. smoltalk lets callers set
 * temperature, so it stays on 2023-06-01.
 */
export function createAnthropicClient(
  apiKey: string,
  headers: Record<string, string> = {},
): Anthropic {
  return new Anthropic({
    dangerouslyAllowBrowser: true,
    apiKey,
    defaultHeaders: { ...headers, "anthropic-version": "2023-06-01" },
  });
}

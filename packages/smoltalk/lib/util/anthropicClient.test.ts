import { describe, it, expect, vi, afterEach } from "vitest";
import { createAnthropicClient } from "./anthropicClient.js";

describe("createAnthropicClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The SDK's own default, 2026-10-21, returns a 400 for temperature.
  it("sends the 2023-06-01 API version", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", {
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await createAnthropicClient("ak").messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get("anthropic-version")).toBe("2023-06-01");
  });
});

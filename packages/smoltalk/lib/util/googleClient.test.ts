import { describe, it, expect, vi, afterEach } from "vitest";
import { createGoogleClient } from "./googleClient.js";

describe("createGoogleClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The SDK's own default moved to v1, which rejects newer models and settings.
  it("sends requests to the v1beta API", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", {
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await createGoogleClient("gk").models.generateContent({
      model: "gemini-2.5-flash",
      contents: "hi",
    });

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(String(url)).toContain("/v1beta/models/gemini-2.5-flash:generateContent");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { getClient } from "../client.js";
import { systemMessage, userMessage } from "../classes/message/index.js";
import { SmolQuotaError } from "../smolError.js";
import { getLogger } from "../util/logger.js";
import { validateHostedTools } from "../util/hostedTools.js";
import type { SmolConfig, StreamChunk } from "../types.js";
import {
  OPENAI_SUBSCRIPTION_BASE_URL,
  SmolOpenAiSubscription,
} from "./openaiSubscription.js";

const TOKEN = "subscription-token";

function makeClient(): SmolOpenAiSubscription {
  return new SmolOpenAiSubscription({
    model: "gpt-5",
    provider: "openai-subscription",
    messages: [],
    apiKey: { openAiSubscription: TOKEN },
  });
}

/** Replaces the SDK's streaming create call. Returns the requests it was given. */
function fakeStream(client: SmolOpenAiSubscription, events: any[]): any[] {
  const requests: any[] = [];
  (client as any).client.responses.create = async (request: any) => {
    requests.push(request);
    async function* gen() {
      for (const event of events) {
        yield event;
      }
    }
    return gen();
  };
  return requests;
}

/** Replaces the SDK's streaming create call with one whose request fails,
 *  as an HTTP error does before the stream opens. */
function failingStream(client: SmolOpenAiSubscription, error: unknown): void {
  (client as any).client.responses.create = async () => {
    throw error;
  };
}

/** Server-sent events, as OpenAI streams a response. */
function sse(events: any[]): Response {
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  return new Response(body.join(""), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function config(over: Partial<SmolConfig> = {}): SmolConfig {
  return {
    model: "gpt-5",
    provider: "openai-subscription",
    messages: [systemMessage("Be brief."), userMessage("hi")],
    ...over,
  } as SmolConfig;
}

async function drain(stream: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

const textDelta = { type: "response.output_text.delta", delta: "Hello" };
const completed = {
  type: "response.completed",
  response: {
    status: "completed",
    output: [],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  },
};
const usageLimitFailed = {
  type: "response.failed",
  response: {
    status: "failed",
    output: [],
    error: {
      code: "subscription_sharing_usage_limit_exceeded",
      message: "Usage limit reached.",
    },
  },
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getClient for openai-subscription", () => {
  it("builds the subscription client from its own token", () => {
    const client = getClient({
      model: "gpt-5",
      provider: "openai-subscription",
      apiKey: { openAiSubscription: TOKEN },
    });
    expect(client).toBeInstanceOf(SmolOpenAiSubscription);
  });

  it("refuses without a token, even when OPENAI_API_KEY is set", () => {
    vi.stubEnv("OPENAI_API_KEY", "api-key");
    vi.stubEnv("OPENAI_SUBSCRIPTION_TOKEN", "");
    expect(() =>
      getClient({ model: "gpt-5", provider: "openai-subscription", apiKey: { openAi: "api-key" } }),
    ).toThrow(/ChatGPT access token/);
  });
});

describe("SmolOpenAiSubscription", () => {
  it("sends the token to OpenAI's address only, whatever the environment says", () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://proxy.example.com/v1");
    vi.stubEnv("OPENAI_ORG_ID", "org-123");
    vi.stubEnv("OPENAI_PROJECT_ID", "proj-123");
    vi.stubEnv("OPENAI_ADMIN_KEY", "admin-key");
    const sdk = (makeClient() as any).client;
    expect(sdk.apiKey).toBe(TOKEN);
    expect(sdk.baseURL).toBe(OPENAI_SUBSCRIPTION_BASE_URL);
    expect(sdk.organization).toBeNull();
    expect(sdk.project).toBeNull();
    expect(sdk.adminAPIKey).toBeNull();
  });

  it("leaves out the fields the route refuses and turns storage off", async () => {
    const client = makeClient();
    const requests = fakeStream(client, [textDelta, completed]);
    await drain(
      client._textStream(
        config({
          maxTokens: 20000,
          temperature: 0.2,
          rawAttributes: { metadata: { a: "b" }, user: "u1", previous_response_id: "resp_1" },
        }),
      ),
    );
    const request = requests[0];
    for (const field of [
      "max_output_tokens",
      "temperature",
      "metadata",
      "user",
      "previous_response_id",
    ]) {
      expect(request).not.toHaveProperty(field);
    }
    expect(request.store).toBe(false);
    expect(request.instructions).toBe("Be brief.");
    expect(request.model).toBe("gpt-5");
  });

  it("keeps logprobs but leaves out top_logprobs, which the route refuses", async () => {
    const client = makeClient();
    const requests = fakeStream(client, [textDelta, completed]);
    await drain(client._textStream(config({ logprobs: { top: 3 } })));
    expect(requests[0].include).toContain("message.output_text.logprobs");
    expect(requests[0]).not.toHaveProperty("top_logprobs");
  });

  it("warns about a dropped field once per process, not once per client", async () => {
    const warn = vi.spyOn(getLogger(), "warn");
    for (let call = 0; call < 2; call++) {
      const client = makeClient();
      fakeStream(client, [textDelta, completed]);
      await drain(client._textStream(config({ rawAttributes: { truncation: "auto" } })));
    }
    const truncationWarnings = warn.mock.calls.filter((args) =>
      String(args[0]).includes("truncation"),
    );
    expect(truncationWarnings).toHaveLength(1);
    warn.mockRestore();
  });

  it("offers hosted web search and reports its results with no cost", async () => {
    expect(validateHostedTools(["web_search"], "gpt-5", "openai-subscription")).toBeNull();
    const client = makeClient();
    const searched = {
      type: "response.completed",
      response: {
        status: "completed",
        output: [{ type: "web_search_call", action: { query: "weather" } }],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      },
    };
    const requests = fakeStream(client, [textDelta, searched]);
    const result = await client._textSync(config({ hostedTools: ["web_search"] }));
    expect(requests[0].tools).toContainEqual({ type: "web_search" });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.hostedToolResults?.[0]).toMatchObject({
      tool: "web_search",
      provider: "openai-subscription",
      queries: ["weather"],
    });
    expect(result.value.cost).toBeUndefined();
  });

  it("streams a sync call and reports token counts with no cost", async () => {
    const client = makeClient();
    const requests = fakeStream(client, [textDelta, completed]);
    const result = await client._textSync(config());
    expect(requests).toHaveLength(1);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.output).toBe("Hello");
    expect(result.value.usage?.outputTokens).toBe(2);
    expect(result.value.cost).toBeUndefined();
  });

  it("raises a quota error when the plan runs out partway through a reply", async () => {
    const client = makeClient();
    fakeStream(client, [textDelta, usageLimitFailed]);
    const error = await drain(client._textStream(config())).catch((err) => err);
    expect(error).toBeInstanceOf(SmolQuotaError);
    expect(error.code).toBe("subscription_sharing_usage_limit_exceeded");
  });

  it("raises a quota error for the usage-limit 429 before the stream opens", async () => {
    const client = makeClient();
    failingStream(
      client,
      new OpenAI.RateLimitError(
        429,
        { code: "subscription_sharing_usage_limit_exceeded", message: "Usage limit reached." },
        undefined,
        new Headers(),
      ),
    );
    const error = await drain(client._textStream(config())).catch((err) => err);
    expect(error).toBeInstanceOf(SmolQuotaError);
    expect(error.status).toBe(429);
  });

  it("keeps the code and param of an unsupported field", async () => {
    const client = makeClient();
    failingStream(
      client,
      new OpenAI.BadRequestError(
        400,
        {
          code: "subscription_sharing_unsupported_capability",
          param: "tools",
          message: "Unsupported tool.",
        },
        undefined,
        new Headers(),
      ),
    );
    const error = await drain(client._textStream(config())).catch((err) => err);
    expect(error.code).toBe("subscription_sharing_unsupported_capability");
    expect(error.param).toBe("tools");
    expect(error.status).toBe(400);
  });

  // Through the real SDK: its `responses.stream()` helper threw "Unhandled
  // response stream event: unknown" on this event, which the plan's route
  // sends with its moderation results.
  it("reads a reply whose stream carries the route's response.metadata event", async () => {
    const client = makeClient();
    const fetch = async (): Promise<Response> =>
      sse([
        { type: "response.created", sequence_number: 0, response: { status: "in_progress", output: [] } },
        {
          type: "response.metadata",
          sequence_number: 1,
          response_id: "resp_1",
          metadata: { openai_chatgpt_moderation_metadata: {} },
        },
        { ...textDelta, sequence_number: 2, item_id: "msg_1", output_index: 0, content_index: 0 },
        { ...completed, sequence_number: 3 },
      ]);
    (client as any).client = new OpenAI({ apiKey: TOKEN, fetch });
    const chunks = await drain(client._textStream(config()));
    expect(chunks.filter((chunk) => chunk.type === "text")).toEqual([
      { type: "text", text: "Hello" },
    ]);
    expect(chunks.at(-1)?.type).toBe("done");
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { decide, type DecisionQuestion } from "./decide.js";
import type { ModelDataBlob } from "./modelData.js";

// Model data that gives one decision model a question cap, for the tests
// that check decide() refuses too many questions before sending a request.
function questionCap(provider: string, modelName: string, maxQuestions: number): ModelDataBlob {
  return {
    schemaVersion: 1,
    generatedAt: "2026-11-09T00:00:00Z",
    models: [{ type: "decision", provider, modelName, maxQuestions }],
    hostedTools: [],
  };
}

const questions: Record<string, DecisionQuestion> = {
  department: {
    type: "choice",
    instructions: "Which team should handle this?",
    criteria: { billing: "payments, refunds", support: "help, bugs" },
  },
  urgency: {
    type: "score",
    instructions: "How urgent?",
    criteria: ["not urgent", "urgent", "critical"],
  },
  churn: { type: "noul", instructions: "Likely to cancel?" },
};

const answers = {
  department: {
    type: "choice",
    choice: "billing",
    confidence: 0.86,
    probabilities: { billing: 0.91, support: 0.09 },
  },
  urgency: {
    type: "score",
    score: 1.2,
    confidence: 0.6,
    legend: { "0": "not urgent", "1": "urgent", "2": "critical" },
    probabilities: { "0": 0.1, "1": 0.6, "2": 0.3 },
  },
  churn: { type: "noul", noul: 0.1 },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("decide", () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.TYPESAFE_API_KEY;
  const originalBase = process.env.TYPESAFE_BASE_URL;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    fetchMock = vi.fn(async () =>
      jsonResponse({ model: "jev-1.13", answers, usage: { input_tokens: 42, output_tokens: 0 } }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    delete process.env.TYPESAFE_API_KEY;
    delete process.env.TYPESAFE_BASE_URL;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = originalKey;
    if (originalBase === undefined) delete process.env.TYPESAFE_BASE_URL;
    else process.env.TYPESAFE_BASE_URL = originalBase;
  });

  const config = { model: "jev-latest", apiKey: { typesafe: "k" } };

  it("sends the documented request body to the systemone endpoint", async () => {
    const state = { subject: "Refund not received", body: "I cancelled two weeks ago" };
    const r = await decide(state, questions, config);
    expect(r.success).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
    // The noul goes out with no criteria, as the Jev example request does.
    expect(JSON.parse(init.body as string)).toEqual({ model: "jev-latest", state, questions });
  });

  it("returns each answer with its type tag, the usage, and the reported model", async () => {
    const r = await decide("hello", questions, config);
    if (!r.success) throw new Error(r.error);
    expect(r.value.answers).toEqual(answers);
    expect(r.value.usage).toEqual({ inputTokens: 42, outputTokens: 0 });
    expect(r.value.model).toBe("jev-1.13");
  });

  it("reports the server's output tokens without pricing them", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers, usage: { input_tokens: 1_000_000, output_tokens: 20 } }),
    );
    const r = await decide("hello", questions, config);
    if (!r.success) throw new Error(r.error);
    expect(r.value.usage).toEqual({ inputTokens: 1_000_000, outputTokens: 20 });
    expect(r.value.cost?.outputCost).toBe(0);
    expect(r.value.cost?.totalCost).toBe(0.042);
  });

  it("prices a registry model by the requested name, not the versioned one the server reports", async () => {
    const r = await decide("hello", questions, config);
    if (!r.success) throw new Error(r.error);
    // 42 tokens at $0.042 per million.
    expect(r.value.cost).toEqual({
      inputCost: 0.000002,
      outputCost: 0,
      totalCost: 0.000002,
      currency: "USD",
    });
  });

  // jev-1.16: $0.021 per million until 2027-01-01, then $0.042.
  it.each([
    { now: "2026-12-31T23:59:59Z", inputCost: 0.021 },
    { now: "2027-01-01T00:00:00Z", inputCost: 0.042 },
  ])("uses the price that applies at $now", async ({ now, inputCost }) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    try {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ answers, usage: { input_tokens: 1_000_000, output_tokens: 0 } }),
      );
      const r = await decide("hello", questions, {
        ...config,
        model: "jev-1.16",
        modelData: {
          schemaVersion: 1,
          generatedAt: "2026-12-16T00:00:00Z",
          hostedTools: [],
          models: [{
            type: "decision",
            provider: "typesafe",
            modelName: "jev-1.16",
            inputTokenCost: 0.021,
            priceChange: { date: "2027-01-01", inputTokenCost: 0.042 },
          }],
        },
      });
      if (!r.success) throw new Error(r.error);
      expect(r.value.cost?.totalCost).toBe(inputCost);
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no cost for a model the registry does not know", async () => {
    const r = await decide("hello", questions, {
      model: "laya-en",
      provider: "typesafe",
      apiKey: { typesafe: "k" },
    });
    if (!r.success) throw new Error(r.error);
    expect(r.value.cost).toBeUndefined();
  });

  it("fails before any request for an unknown model with no provider", async () => {
    const r = await decide("hello", questions, { model: "laya-en", apiKey: { typesafe: "k" } });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/not recognized/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails before any request for an unsupported decision provider", async () => {
    // An Anthropic text model: anthropic has no decision provider. (This used
    // gpt-4o-mini until openai became a decision provider.)
    const r = await decide("hello", questions, { model: "claude-haiku-5-5", apiKey: { typesafe: "k" } });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/does not answer decisions/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a model the catalog lists only as text, since decide() was asked for a decision", async () => {
    // The catalog can lag behind a provider (a new model is often listed as
    // text first), and llama-cpp's decision models are chat models. The
    // server is the judge of whether a model answers decisions.
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    await decide("hello", questions, { model: "gpt-4o-mini" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/decisions");
  });

  it("reads the key from config, then the environment", async () => {
    process.env.TYPESAFE_API_KEY = "env-key";
    await decide("hello", questions, { model: "jev-latest" });
    let init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer env-key");

    await decide("hello", questions, config);
    init = fetchMock.mock.calls[1][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
  });

  it("fails without a key and names the setting", async () => {
    const r = await decide("hello", questions, { model: "jev-latest" });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/TYPESAFE_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses baseUrl.typesafe for a Laya server and keeps the path", async () => {
    await decide("hello", questions, {
      ...config,
      baseUrl: { typesafe: "http://localhost:8000/" },
    });
    expect(fetchMock.mock.calls[0][0]).toBe("http://localhost:8000/v1/systemone");
  });

  it("uses OpenRouter credentials and its versioned decision endpoint", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "env-or-key");
    const openRouter = { model: "jev-1.13", provider: "openrouter" };
    const fromEnv = await decide("hello", questions, openRouter);
    expect(fromEnv.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/systemone");
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      Authorization: "Bearer env-or-key",
    });

    const fromConfig = await decide("hello", questions, {
      ...openRouter,
      apiKey: { openRouter: "config-or-key", typesafe: "unrelated-key" },
    });
    expect(fromConfig.success).toBe(true);
    const init = fetchMock.mock.calls[1][1] as RequestInit;
    expect(init.headers).toMatchObject({ Authorization: "Bearer config-or-key" });
    expect(JSON.parse(init.body as string)).toEqual({ model: "jev-1.13", state: "hello", questions });
  });

  it("names OpenRouter's key setting when only a TypeSafe key is supplied", async () => {
    const r = await decide("hello", questions, {
      model: "jev-1.13",
      provider: "openrouter",
      apiKey: { typesafe: "unrelated-key" },
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toContain("config.apiKey.openRouter");
    expect(r.error).toContain("OPENROUTER_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["https://gateway.example/custom/v1", "https://gateway.example/custom/v1/systemone"],
    ["https://gateway.example/custom/v1///", "https://gateway.example/custom/v1/systemone"],
  ])("preserves an OpenRouter base URL %s", async (baseUrl, endpoint) => {
    const r = await decide("hello", questions, {
      model: "jev-1.13",
      provider: "openrouter",
      apiKey: { openRouter: "or-key" },
      baseUrl: { openRouter: baseUrl },
    });
    expect(r.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(endpoint);
  });

  it("prices the requested OpenRouter decision model", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ model: "typesafe/jev-1.13-20260917", answers, usage: { input_tokens: 1_000_000, output_tokens: 20 } }),
    );
    const r = await decide("hello", questions, {
      model: "jev-1.13",
      provider: "openrouter",
      apiKey: { openRouter: "or-key" },
    });
    if (!r.success) throw new Error(r.error);
    expect(r.value.cost).toEqual({ inputCost: 0.042, outputCost: 0, totalCost: 0.042, currency: "USD" });
    expect(r.value.model).toBe("typesafe/jev-1.13-20260917");
    expect(r.value.usage).toEqual({ inputTokens: 1_000_000, outputTokens: 20 });
  });

  it("enforces the OpenRouter model's question cap before sending a request", async () => {
    const many: Record<string, DecisionQuestion> = {};
    for (let i = 0; i < 65; i++) {
      many[`q${i}`] = { type: "noul", instructions: `Question ${i}?` };
    }
    const r = await decide("hello", many, {
      model: "jev-1.13",
      provider: "openrouter",
      apiKey: { openRouter: "or-key" },
      modelData: questionCap("openrouter", "jev-1.13", 64),
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/at most 64/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an empty question map", async () => {
    const r = await decide("hello", {}, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/at least one question/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses more questions than the model accepts", async () => {
    const many: Record<string, DecisionQuestion> = {};
    for (let i = 0; i < 65; i++) {
      many[`q${i}`] = { type: "noul", instructions: `Question ${i}?` };
    }
    // No Jev model has a question limit today, so the test sets one.
    const r = await decide("hello", many, {
      ...config,
      model: "jev-1.13",
      modelData: questionCap("typesafe", "jev-1.13", 64),
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/at most 64/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends more than 64 questions to a model with no question limit", async () => {
    const many: Record<string, DecisionQuestion> = {};
    for (let i = 0; i < 65; i++) {
      many[`q${i}`] = { type: "noul", instructions: `Question ${i}?` };
    }
    await decide("hello", many, config);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(Object.keys(JSON.parse(init.body as string).questions)).toHaveLength(65);
  });

  it("refuses a choice with one option and a score with one level", async () => {
    const one = await decide(
      "hello",
      { d: { type: "choice", instructions: "?", criteria: { a: "only" } } },
      config,
    );
    expect(one.success).toBe(false);
    if (!one.success) expect(one.error).toMatch(/fewer than two options/);

    const level = await decide(
      "hello",
      { s: { type: "score", instructions: "?", criteria: ["one"] } },
      config,
    );
    expect(level.success).toBe(false);
    if (!level.success) expect(level.error).toMatch(/fewer than two levels/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails on an HTTP error with the status and body", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "bad key" }, 401));
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/status 401/);
    expect(r.error).toMatch(/bad key/);
    expect(r.status).toBe(401);
  });

  it("carries no status on a failure that is not an HTTP response", async () => {
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.status).toBeUndefined();
  });

  it("fails on a response with no answers", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ model: "jev-1.13" }));
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/unexpected shape at answers/);
  });

  it("fails on an answer of an unknown type", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers: { ...answers, churn: { type: "vibe", vibe: 1 } } }),
    );
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/unexpected shape at answers.churn/);
  });

  it("fails when a question has no answer", async () => {
    const { churn: _dropped, ...rest } = answers;
    fetchMock.mockResolvedValueOnce(jsonResponse({ answers: rest }));
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/no answer for question "churn"/);
  });

  it("fails when an answer has a different type than its question", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers: { ...answers, churn: answers.department } }),
    );
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/"churn" is a noul but the answer is a choice/);
  });

  it("fails when a choice picks an option that was not offered", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers: { ...answers, department: { ...answers.department, choice: "sales" } } }),
    );
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/"sales", which is not one of its options/);
  });

  it("fails when a noul or a confidence is not a probability", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers: { ...answers, churn: { type: "noul", noul: 1.5 } } }),
    );
    const noul = await decide("hello", questions, config);
    expect(noul.success).toBe(false);
    if (!noul.success) expect(noul.error).toMatch(/noul of 1.5, which is not between 0 and 1/);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers: { ...answers, department: { ...answers.department, confidence: -0.2 } } }),
    );
    const conf = await decide("hello", questions, config);
    expect(conf.success).toBe(false);
    if (!conf.success) expect(conf.error).toMatch(/confidence of -0.2/);
  });

  it("accepts a choice and a score with no confidence, probabilities, or legend", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        answers: {
          department: { type: "choice", choice: "billing" },
          urgency: { type: "score", score: 1.2 },
          churn: { type: "noul", noul: 0.1 },
        },
      }),
    );
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.value.answers.department).toEqual({ type: "choice", choice: "billing" });
    expect(r.value.answers.urgency).toEqual({ type: "score", score: 1.2 });
  });

  it("still checks an optional field that is present", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        answers: { ...answers, department: { type: "choice", choice: "billing", confidence: 1.4 } },
      }),
    );
    const conf = await decide("hello", questions, config);
    expect(conf.success).toBe(false);
    if (!conf.success) expect(conf.error).toMatch(/confidence of 1.4/);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        answers: { ...answers, department: { type: "choice", choice: "billing", probabilities: { sales: 1 } } },
      }),
    );
    const probs = await decide("hello", questions, config);
    expect(probs.success).toBe(false);
    if (!probs.success) expect(probs.error).toMatch(/probability for "sales"/);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        answers: { ...answers, urgency: { type: "score", score: 1, legend: { "0": "a" } } },
      }),
    );
    const legend = await decide("hello", questions, config);
    expect(legend.success).toBe(false);
    if (!legend.success) expect(legend.error).toMatch(/answer's legend has 1/);
  });

  it("treats a prototype name as an option that was not offered", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ answers: { ...answers, department: { type: "choice", choice: "toString" } } }),
    );
    const choice = await decide("hello", questions, config);
    expect(choice.success).toBe(false);
    if (!choice.success) expect(choice.error).toMatch(/answered "toString", which is not one of its options/);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        answers: {
          ...answers,
          department: { type: "choice", choice: "billing", probabilities: { constructor: 0.1 } },
        },
      }),
    );
    const probs = await decide("hello", questions, config);
    expect(probs.success).toBe(false);
    if (!probs.success) expect(probs.error).toMatch(/probability for "constructor"/);
  });

  it("fails when a choice has a probability for an option that was not offered", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        answers: {
          ...answers,
          department: { ...answers.department, probabilities: { billing: 0.9, sales: 0.1 } },
        },
      }),
    );
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toMatch(/probability for "sales", which is not one of its options/);
  });

  it("fails when a score answer does not match the levels sent", async () => {
    const twoLevels = { ...answers.urgency, legend: { "0": "a", "1": "b" } };
    fetchMock.mockResolvedValueOnce(jsonResponse({ answers: { ...answers, urgency: twoLevels } }));
    const legend = await decide("hello", questions, config);
    expect(legend.success).toBe(false);
    if (!legend.success) expect(legend.error).toMatch(/has 3 levels but the answer's legend has 2/);

    const twoProbs = { ...answers.urgency, probabilities: { "0": 0.5, "1": 0.5 } };
    fetchMock.mockResolvedValueOnce(jsonResponse({ answers: { ...answers, urgency: twoProbs } }));
    const probs = await decide("hello", questions, config);
    expect(probs.success).toBe(false);
    if (!probs.success) expect(probs.error).toMatch(/has 3 levels but the answer has 2 probabilities/);

    const outOfRange = { ...answers.urgency, score: 3.5 };
    fetchMock.mockResolvedValueOnce(jsonResponse({ answers: { ...answers, urgency: outOfRange } }));
    const score = await decide("hello", questions, config);
    expect(score.success).toBe(false);
    if (!score.success) expect(score.error).toMatch(/score of 3.5, outside its 3 levels/);
  });

  it("fails without a request when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await decide("hello", questions, { ...config, abortSignal: controller.signal });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toBe("Request was aborted");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails as aborted when the signal fires during the request", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async (_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new Error("The operation was aborted")));
        controller.abort();
      });
    });
    const r = await decide("hello", questions, { ...config, abortSignal: controller.signal });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toBe("Request was aborted");
  });
});

describe("decide through a TypeSafe-compatible gateway", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("knows jev-1.13 without an explicit provider and prices it", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        model: "typesafe/jev-1.13-20260917",
        answers: { churn: { type: "noul", noul: 0.97 } },
        usage: { input_tokens: 1_000_000, output_tokens: 0 },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const r = await decide(
      "hello",
      { churn: { type: "noul", instructions: "Likely to cancel?" } },
      { model: "jev-1.13", apiKey: { typesafe: "or-key" }, baseUrl: { typesafe: "https://openrouter.ai/api" } },
    );
    if (!r.success) throw new Error(r.error);
    expect(fetchMock.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/systemone");
    expect(r.value.cost?.totalCost).toBe(0.042);
    expect(r.value.model).toBe("typesafe/jev-1.13-20260917");
  });
});

describe("decide through OpenAI's Decisions API", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  const openAiReply = {
    model: "gpt-6-luna",
    answers: [
      {
        type: "choice",
        name: "department",
        choice: "billing",
        confidence: 0.86,
        probabilities: [
          { value: "billing", probability: 0.91 },
          { value: "support", probability: 0.09 },
        ],
      },
      {
        type: "score",
        name: "urgency",
        score: 1.2,
        confidence: 0.6,
        probabilities: [
          { value: 0, label: "0", probability: 0.1 },
          { value: 1, label: "1", probability: 0.6 },
          { value: 2, label: "2", probability: 0.3 },
        ],
      },
      { type: "predicate", name: "churn", probability: 0.1 },
    ],
    usage: { input_tokens: 40, output_tokens: 0 },
  };

  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "");
    fetchMock = vi.fn(async () => jsonResponse(openAiReply));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = originalFetch;
  });

  const config = { model: "gpt-6-luna", apiKey: { openAi: "sk-test" } };

  it("sends gpt-6-luna with no provider to OpenAI's decisions endpoint, translated", async () => {
    await decide("I was charged twice.", questions, config);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/decisions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("gpt-6-luna");
    expect(body.input).toBe("I was charged twice.");
    expect(body.questions.map((q: { type: string; name: string }) => [q.type, q.name])).toEqual([
      ["choice", "department"],
      ["score", "urgency"],
      ["predicate", "churn"],
    ]);
  });

  it("returns System One answer shapes and prices input at $0.10 per million", async () => {
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.value.answers).toEqual(answers);
    expect(r.value.usage).toEqual({ inputTokens: 40, outputTokens: 0 });
    expect(r.value.model).toBe("gpt-6-luna");
    expect(r.value.cost).toEqual({
      inputCost: 0.000004,
      outputCost: 0,
      totalCost: 0.000004,
      currency: "USD",
    });
  });

  it("fails before any request without a key", async () => {
    const r = await decide("hello", questions, { model: "gpt-6-luna" });
    expect(r).toEqual({
      success: false,
      error: "No OpenAI API key provided. Set config.apiKey.openAi or the OPENAI_API_KEY environment variable.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the status of a 429", async () => {
    fetchMock.mockResolvedValueOnce(new Response("rate limited", { status: 429 }));
    const r = await decide("hello", questions, config);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.status).toBe(429);
  });

  it("refuses 401 questions before any request, from the catalog's cap", async () => {
    const many: Record<string, DecisionQuestion> = {};
    for (let i = 0; i < 401; i++) {
      many[`q${i}`] = { type: "noul", instructions: `Question ${i}?` };
    }
    const r = await decide("hello", many, config);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error).toMatch(/401 given, the model accepts at most 400/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a state that cannot be turned into JSON as a failure", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const asPart = await decide(circular, questions, config);
    expect(asPart.success).toBe(false);
    // An array holding a non-object is sent as JSON text, built before the request.
    const asText = await decide(["a", circular], questions, config);
    expect(asText.success).toBe(false);
    if (!asText.success) expect(asText.error).toMatch(/could not be turned into JSON/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses baseUrl.openAi when it is set", async () => {
    await decide("hello", questions, { ...config, baseUrl: { openAi: "http://proxy.test/v1/" } });
    expect(fetchMock.mock.calls[0][0]).toBe("http://proxy.test/v1/decisions");
  });
});

describe("decide through a Laya server (provider laya)", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv("LAYA_BASE_URL", "");
    fetchMock = vi.fn(async () => jsonResponse({ model: "laya", answers }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = originalFetch;
  });

  function sent(call: number): { url: string; headers: Record<string, string> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, headers: init.headers as Record<string, string> };
  }

  it("goes to the local default address with no key and no Authorization header", async () => {
    const r = await decide("hello", questions, { provider: "laya", model: "laya" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.value.cost).toBeUndefined();
    expect(sent(0).url).toBe("http://127.0.0.1:8000/v1/systemone");
    expect(sent(0).headers.Authorization).toBeUndefined();
  });

  it("reads LAYA_BASE_URL, and baseUrl.laya wins over it", async () => {
    vi.stubEnv("LAYA_BASE_URL", "http://gpu-box:9000/");
    await decide("hello", questions, { provider: "laya", model: "laya" });
    expect(sent(0).url).toBe("http://gpu-box:9000/v1/systemone");

    await decide("hello", questions, {
      provider: "laya",
      model: "laya",
      baseUrl: { laya: "http://other:8001" },
    });
    expect(sent(1).url).toBe("http://other:8001/v1/systemone");
  });

  it("sends apiKey.laya when it is set, for a server behind a proxy", async () => {
    await decide("hello", questions, { provider: "laya", model: "laya", apiKey: { laya: "proxy-key" } });
    expect(sent(0).headers.Authorization).toBe("Bearer proxy-key");
  });

  it("still reaches a Laya server the old way, through typesafe", async () => {
    await decide("hello", questions, {
      provider: "typesafe",
      model: "laya",
      apiKey: { typesafe: "unused" },
      baseUrl: { typesafe: "http://127.0.0.1:8000" },
    });
    expect(sent(0).url).toBe("http://127.0.0.1:8000/v1/systemone");
  });
});

# Smoltalk

Smoltalk exposes a common API to different LLM providers, with built-in cost tracking, structured output, tool calling, streaming, and observability hooks. Here is a simple example.

## Install

```bash 
pnpm install smoltalk
```

Smoltalk needs Node 22 or later, as the OpenAI and Google SDKs it uses do.

## Hello world example

```typescript
import { text, userMessage } from "smoltalk";

async function main() {
  const messages = [userMessage("Write me a 10 word story.")];
  const response = await text({
    messages,
    model: "gpt-5.4",
  });
  console.log(response);
}

main();
```

This is functionality that other packages allow.
<details>
  <summary>Response</summary>

```
{
  success: true,
  value: {
    output: 'Clock stopped; everyone smiled as tomorrow finally arrived before yesterday.',
    toolCalls: [],
    usage: {
      inputTokens: 14,
      outputTokens: 15,
      cachedInputTokens: 0,
      totalTokens: 29
    },
    cost: {
      inputCost: 0.000035,
      outputCost: 0.000225,
      cachedInputCost: undefined,
      totalCost: 0.00026,
      currency: 'USD'
    },
    model: 'gpt-5.4',
    stopReason: 'stop',
    rawStopReason: 'stop'
  }
}
```
</details>

## Longer tutorial

The top-level `text()` function is the recommended entry point — pass everything in a single config:

```ts
import { text, userMessage } from "smoltalk";

const messages = [
  userMessage("Please use the add function to add the following numbers: 3 and 5"),
];

const resp = await text({
  messages,
  model: "gemini-2.0-flash-lite",
  apiKey: {
    openAi: process.env.OPENAI_API_KEY || "",
    google: process.env.GEMINI_API_KEY || "",
  },
  logLevel: "debug",
});
```

If you want to construct a client once and reuse it across many calls, use `getClient()`:

```ts
import { getClient, userMessage } from "smoltalk";

const client = getClient({
  apiKey: {
    openAi: process.env.OPENAI_API_KEY || "",
    google: process.env.GEMINI_API_KEY || "",
  },
  model: "gemini-2.0-flash-lite",
});

const messages = [userMessage("hi")];
const resp = await client.text({ messages, model: "gemini-2.0-flash-lite" });
```

Here is an example with tool calling:

```ts
import { text, userMessage } from "smoltalk";
import { z } from "zod";

function add({ a, b }: { a: number; b: number }): number {
  return a + b;
}

const addTool = {
  name: "add",
  description: "Adds two numbers together and returns the result.",
  schema: z.object({
    a: z.number().describe("The first number to add"),
    b: z.number().describe("The second number to add"),
  }),
};

const messages = [userMessage("Add 3 and 5")];

const resp = await text({
  messages,
  model: "gemini-2.0-flash-lite",
  tools: [addTool],
});
```

Here is an example with structured output:

```ts
import { text, userMessage } from "smoltalk";
import { z } from "zod";

const messages = [userMessage("How many planets are in the solar system?")];

const resp = await text({
  messages,
  model: "gemini-2.0-flash-lite",
  responseFormat: z.object({
    result: z.number(),
  }),
});
```

A couple of design decisions to note:
- You specify different API keys using different parameter names. This means you could set a couple of different API keys and then be able to change the model name without worrying about the keys, which makes things easier for code generation.
- The schema for tools and structured outputs is defined using Zod.
- Parameter names are camel case, as that is the naming convention in TypeScript. They are converted to snake case for you if required by the APIs.

> **`z.any()` in a structured-output schema.** Providers reject an unconstrained
> ("any") schema, since the point of structured output is that it's structured. A
> nested `z.any()` field is therefore coerced to a **string** (`{type:"string"}`) —
> so `z.object({ data: z.any() })` will have the model emit a string for `data`, not
> an arbitrary object. If the *entire* `responseFormat` is `z.any()`/`z.unknown()`,
> structured output is dropped and the model returns free text. Use a concrete Zod
> shape when you need a specific structure.

## Stop reason

Any result from a model response carries why the turn ended, normalized across
providers:

- `stopReason` — a unified value: `"stop"` (natural completion), `"length"` (hit
  max tokens), `"tool_use"` (model wants to call a tool), `"content_filter"`
  (safety/policy/refusal), `"stop_sequence"`, `"pause"`, or `"other"`.
- `rawStopReason` — the untouched provider value (e.g. `end_turn`, `MAX_TOKENS`,
  `tool_calls`), for when you need provider-specific nuance.

```ts
import { textSync, userMessage } from "smoltalk";

const r = await textSync({
  model: "claude-sonnet-4-6",
  maxTokens: 100,
  messages: [userMessage("Write a long essay about otters.")],
});
if (r.success && r.value.stopReason === "length") {
  // response was truncated — raise maxTokens or continue the turn
}
```

Both fields appear on the non-streaming result and on the streaming `done` chunk's
result. They are optional: a result produced without calling a provider (e.g. a
tool-loop halt) has neither.

Two provider notes:
- Google reports `STOP` even for tool-call turns, so `stopReason` is normalized to
  `"tool_use"` there when tool calls are present (`rawStopReason` still shows `STOP`).
- The OpenAI Responses API has no single finish-reason field, so its `rawStopReason`
  is the response *status* (`"completed"`) or the incomplete reason
  (`"max_output_tokens"`), rather than a chat-style `"stop"`.

## Configuration Options

`SmolConfig` is a single config type passed to `text()`. It contains everything: API keys, model selection, request parameters, and observability options.

| Option | Type | Description |
|--------|------|-------------|
| `model` | `ModelName` | **Required.** The model to use (e.g. `"gpt-4o"`, `"gemini-2.0-flash-lite"`). |
| `messages` | `Message[]` | **Required.** The conversation messages to send. |
| `apiKey` | `{ openAi?, openAiSubscription?, google?, anthropic?, ollama?, openRouter?, deepInfra?, liteLlm?, openAiCompat? }` | API keys, nested by provider. Each falls back to its conventional env var (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `DEEPINFRA_API_KEY`, `LITELLM_API_KEY`, `OPENAI_COMPAT_API_KEY`). Ollama has no env-var fallback for the key. |
| `baseUrl` | `{ ollama?, openRouter?, deepInfra?, liteLlm?, openAiCompat?, mlx? }` | Custom base URLs. `ollama` defaults to `$OLLAMA_HOST` then `http://localhost:11434`; `openRouter`/`deepInfra` defaults are baked in; `mlx` defaults to `$MLX_BASE_URL` then `http://127.0.0.1:8080/v1`; `liteLlm`/`openAiCompat` require an explicit URL (or `LITELLM_BASE_URL` / `OPENAI_COMPAT_BASE_URL` env). |
| `provider` | `Provider` | Override provider detection. One of `"openai"`, `"openai-responses"`, `"openai-subscription"`, `"google"`, `"ollama"`, `"anthropic"`, `"openrouter"`, `"deepinfra"`, `"litellm"`, `"openai-compat"`, `"mlx"`, or any provider registered via `registerProvider()`. |
| `logLevel` | `LogLevel` | Logging verbosity: `"debug"`, `"info"`, `"warn"`, `"error"`. |
| `tools` | `{ name, description?, schema }[]` | Tool definitions. `schema` is a Zod object schema. |
| `responseFormat` | `ZodType` | Zod schema for structured output. The response is parsed and validated against this schema. |
| `responseFormatOptions` | `object` | Fine-grained control over structured output (see below). |
| `maxTokens` | `number` | Maximum number of output tokens to generate. |
| `temperature` | `number` | Sampling temperature (0–2). Left out, with a warning, for a model that refuses one. |
| `toolChoice` | `"auto" \| "none" \| "required" \| { tool: string }` | Whether the model may, must or must not call a tool. A model that refuses a forced call returns a failure before anything is sent. Ollama honours only `"none"`; the llama.cpp and WebLLM plugins ignore it. |
| `parallelToolCalls` | `boolean` | Whether to allow the model to call multiple tools in parallel. OpenAI only. |
| `stream` | `boolean` | If `true`, returns an `AsyncGenerator<StreamChunk>` instead of a `Promise`. |
| `thinking` | `{ enabled, budgetTokens? }` | Enable extended thinking / thought signatures (Anthropic and Google). |
| `reasoningEffort` | `"none" \| "minimal" \| "low" \| "medium" \| "high" \| "xhigh" \| "max"` | Provider-agnostic reasoning effort level. A level the model does not have becomes the nearest one it has. `"none"` turns reasoning off where the model allows it. |
| `reasoningSummary` | `boolean` | Ask for a summary of the model's reasoning on `result.reasoning`. OpenAI Responses, Anthropic (when thinking is on, or on a model that always thinks), and Gemini; other providers ignore it. Never turns thinking on. |
| `openRouter` | `{ provider?: { order?, only?, ignore?, allowFallbacks?, requireParameters?, dataCollection?, sort?, quantizations? } }` | Which companies OpenRouter may send the call to. OpenRouter only; other providers ignore it. |
| `logprobs` | `{ top?: number }` | Return each generated token's log probability on `result.logprobs`, with `top` alternatives per token. OpenAI only; other providers ignore it. |
| `maxMessages` | `number` | If the message list exceeds this count, returns a failure instead of calling the API. |
| `abortSignal` | `AbortSignal` | Cancel an in-flight request. |
| `timeoutMs` | `number` | The longest the call may take from start to finish, retries and streaming included. Past it the call throws a `SmolTimeoutError`. (An abort is a failure, or a `timeout` chunk in a stream.) |
| `maxRetries` | `number` | How many times the provider's SDK sends a failed request again. Unset, each SDK has its own default. |
| `toolLoopDetection` | `ToolLoopDetection` | Detect and break tool-call loops. See below. |
| `rawAttributes` | `Record<string, any>` | Request fields smoltalk has no option for, such as `{ top_k: 5 }`. Fields smoltalk builds itself (the model, messages, tools, token cap) are left out with a warning. For Gemini, put them under `config`. |
| `headers` | `Record<string, string>` | Extra HTTP headers, such as a gateway's. They cannot replace the credential. |
| `statelog` | `object` | Configuration for Statelog observability/tracing integration. |
| `metadata` | `Record<string, any>` | Arbitrary metadata. |

### `responseFormatOptions`

Used with `responseFormat` to control validation behavior (currently OpenAI only).

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `name` | `string` | | Name for the response format schema. |
| `strict` | `boolean` | | Whether to use strict schema validation. |
| `numRetries` | `number` | `2` | How many times to retry if the response fails schema validation. |
| `allowExtraKeys` | `boolean` | | If `true`, strips unexpected keys instead of failing validation. |
| `separateFromTools` | `boolean` | `true` | Local providers only (`mlx`, `llama-cpp`). See below. |

#### Tools and a response format in one call

Some providers cannot hold a reply to a schema while the model may still call
a tool. Google rejects the combination. A local server (`mlx`, `llama-cpp`)
accepts it but leaves the schema unenforced, because a tool call is not JSON,
and a local model then tends to answer in prose.

For these providers smoltalk makes the call as two requests. The first
carries the tools and no schema. If the model calls a tool, that is the
result, and your tool loop carries on as usual. Once the model answers in
words, a second request asks for that answer in the schema, and that is the
`output` you get. Usage and cost cover both requests.

On the local providers the second request keeps the whole conversation, so a
field such as "did this cover everything the user asked?" can be answered.
`mlx` also keeps the tool list and sends `tool_choice: "none"`, so the server
can reuse its cached prompt. `responseFormatOptions.separateFromTools: false`
sends one request instead and leaves the schema unenforced. A streamed call
is never split.

With `strict: true`, a reply that fails validation is retried as usual. The
retry repeats only the second request, so the model cannot answer "fix this
JSON" with another tool call.

### `toolLoopDetection`

Detects when the model is stuck in a repetitive tool-call loop.

| Option | Type | Description |
|--------|------|-------------|
| `enabled` | `boolean` | Whether loop detection is active. |
| `maxCalls` | `number` | Number of calls to a specific tool before triggering intervention. |
| `intervention` | `string` | Action to take: `"remove-tool"`, `"remove-all-tools"`, `"throw-error"`, or `"halt-execution"`. |
| `excludeTools` | `string[]` | Tool names to ignore when counting calls. |

### `toolOptions`

| Option | Type | Description |
|--------|------|-------------|
| `repairStringifiedArguments` | `boolean` | Defaults to `true`. Some endpoints (seen on OpenRouter when a server tool is in the request) send every tool argument as JSON text: `timeout: "30"`, `headers: "{}"`, `allowedDomains: "[]"`. Each tool call's arguments are checked against the tool's zod schema; any rejected string that parses as JSON is replaced by its value, and the change is kept only if the whole set then fits the schema. Set to `false` to receive arguments exactly as the provider sent them. |

The repair never touches a string the schema accepts, so a parameter typed
`string | object` (or `z.any()`) that such an endpoint sends as `"{}"` arrives
as that string. The text `"null"` is the one exception: once another argument
on the same call has been repaired, a remaining `"null"` becomes `null` where
the schema allows it. A tool schema with an async refinement cannot be checked
synchronously, so its arguments are passed through unchanged.

## Hosted OpenAI-compatible providers

Smoltalk ships four built-in providers for hosted open-source models that all
speak the OpenAI chat-completions shape. Use these when you want to run a
Llama, GLM, Qwen, etc. via someone else's hosted infrastructure without
adding a new dependency. You must pass `provider:` explicitly because these
model ids aren't in the smoltalk registry.

| `provider:` | What it is | Required config | Cost source |
|-------------|------------|-----------------|-------------|
| `"openrouter"` | OpenRouter.ai aggregator | `apiKey.openRouter` (or `OPENROUTER_API_KEY`) | `usage.cost` |
| `"deepinfra"` | DeepInfra hosted models | `apiKey.deepInfra` (or `DEEPINFRA_API_KEY`) | `usage.estimated_cost` |
| `"litellm"`   | Your own LiteLLM proxy   | `apiKey.liteLlm` + `baseUrl.liteLlm` (or `LITELLM_API_KEY` / `LITELLM_BASE_URL`) | `x-litellm-response-cost` header (non-stream only) |
| `"openai-compat"` | Any OpenAI-shape backend (vLLM, TGI, LM Studio…) | `apiKey.openAiCompat` + `baseUrl.openAiCompat` (or `OPENAI_COMPAT_API_KEY` / `OPENAI_COMPAT_BASE_URL`) | Best-effort: reads `usage.cost`/`estimated_cost`/`cost_usd` if present |
| `"mlx"` | An MLX server on localhost (`mlx_lm.server`, or `agency local serve`) | none — `baseUrl.mlx` or `MLX_BASE_URL` (default `http://127.0.0.1:8080/v1`); no API key | Always `0` |

```ts
import { textSync, userMessage } from "smoltalk";

const r = await textSync({
  model: "z-ai/glm-5.2",
  provider: "openrouter",
  apiKey: { openRouter: process.env.OPENROUTER_API_KEY! },
  messages: [userMessage("hi")],
});
// r.value.cost.totalCost is a real OpenRouter-reported USD cost.
```

OpenRouter sends each model to one of several companies that host it. `openRouter.provider` chooses which ones it may use. The fields mirror OpenRouter's [provider routing options](https://openrouter.ai/docs/features/provider-routing), in camelCase (`allowFallbacks` is sent as `allow_fallbacks`):

```ts
import { textSync, userMessage } from "smoltalk";

const r = await textSync({
  model: "z-ai/glm-5.3-flash",
  provider: "openrouter",
  openRouter: { provider: { ignore: ["open-inference"] } },
  messages: [userMessage("hi")],
});
```

**Capability matrix:**

|                 | chat | embeddings | image generation | `web_search` hosted tool |
|-----------------|------|------------|------------------|--------------------------|
| `openrouter`    | ✅   | ❌         | ❌               | ✅ (`openrouter:web_search` server tool when the request has function tools; `web` plugin otherwise) |
| `deepinfra`     | ✅   | ✅         | ❌ (uses per-model endpoints, not OpenAI shape) | ❌ |
| `litellm`       | ✅   | ✅         | ✅ (if the upstream model supports it) | ✅ (if upstream supports it) |
| `openai-compat` | ✅   | ✅         | ✅ (backend-dependent) | depends on backend |
| `mlx`           | ✅   | ✅         | ❌               | ❌ |

Smoltalk surfaces a clear `failure(...)` from `embed()`/`image()` for the
unsupported combinations rather than silently dropping the call.

**Running a local LiteLLM proxy:**

```bash
pip install 'litellm[proxy]'
litellm --model openai/gpt-4o
# In your code: baseUrl: { liteLlm: "http://localhost:4000" }
```

## ChatGPT subscriptions

`provider: "openai-subscription"` sends a request to OpenAI's Responses API
paid from the user's ChatGPT plan instead of an API key. This is "ChatGPT
plan usage" in OpenAI's Sign in with ChatGPT. Your app signs the user in and
refreshes the token. smoltalk only takes the access token:

```ts
import { text, userMessage } from "smoltalk";

// From your app's Sign in with ChatGPT flow.
declare const accessToken: string;

const result = await text({
  model: "gpt-5",
  provider: "openai-subscription",
  apiKey: { openAiSubscription: accessToken }, // or OPENAI_SUBSCRIPTION_TOKEN
  messages: [userMessage("Hello")],
});
```

How it differs from `openai-responses`:

- **The credential** is the ChatGPT access token. The client never reads
  `OPENAI_API_KEY`, so a subscription request is never paid by an API key.
- **The address** is always `https://api.openai.com/v1`. `OPENAI_BASE_URL`,
  `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_ADMIN_KEY` are ignored.
- **Fields the route refuses are left out**, with one warning per field per
  process: `maxTokens` (`max_output_tokens`), `temperature`, `top_p`,
  `metadata`, `user`, `previous_response_id` and the others in
  `OPENAI_SUBSCRIPTION_REFUSED_FIELDS`. So code written for any provider runs
  unchanged, but there is no output cap. `logprobs` still works, without
  `top` alternatives (`top_logprobs` is refused).
- **Hosted web search** (`hostedTools: ["web_search"]`) is offered, with no
  cost. OpenAI applies the account's policy, so it can still be refused.
- **Every request streams**, with `store: false`. `textSync` streams and
  returns the finished reply.
- **No cost.** The plan, or ChatGPT credits the user allowed, pays, and no
  response says which. `usage` still has the token counts.
- **A used-up plan** (`subscription_sharing_usage_limit_exceeded`) is a
  `SmolQuotaError`. Other errors keep OpenAI's `code` and `param` on the
  `SmolError`.

The model's capabilities (reasoning, input types) come from the
`openai-responses` and `openai` entries in the registry. The models a user may use come from their account:
`GET /v1/models` with the token, which your app reads.

## Refreshing model data

Smoltalk ships a baked-in model registry (pricing, context limits, capabilities).
Because that data goes stale between releases, you can pull a fresh copy at
runtime and layer it over the built-ins. **You decide where to store it** —
smoltalk never writes to disk.

```ts
import { refreshModels, registerModelData } from "smoltalk";

// Fetch the latest data (from a URL smoltalk controls by default).
const result = await refreshModels();
if (result.success) {
  // Persist result.value however you like (file, KV store, etc.),
  // then register it once at startup:
  registerModelData(result.value);
}
```

Precedence is **per-call `config.modelData` > `registerModelData` (global) >
baked-in baseline**, merged field-by-field (a refreshed field wins; missing
fields never erase built-in values). Per-call override:

```ts
import { textSync, type Message, type ModelDataBlob } from "smoltalk";

declare const messages: Message[];
declare const modelData: ModelDataBlob;

await textSync({ model: "claude-opus-4-8", messages, modelData });
```

Override the source URL with the `SMOLTALK_MODEL_DATA_URL` env var or
`refreshModels({ url })`. The URL may be remote (`https://`, e.g. your own
self-hosted catalog) or local (`file://…/model-data.json`). The blob also carries
a `hostedTools` catalog (`getHostedTools()`); the published file is kept current
by a daily CI job that translates [models.dev](https://models.dev) into
smoltalk's shape.

## Custom models & pricing

If you use a model that isn't in smoltalk's baked-in catalog (a self-hosted
model, a brand-new release, an OpenAI-compatible endpoint), smoltalk has no
pricing for it and the `cost` field is simply omitted from the result — nothing
errors, you just get `usage` without `cost`. Teach it the price and cost
tracking starts working.

**One model — `registerTextModel` (recommended).** Register once at startup:

```ts
import { registerTextModel, textSync, userMessage } from "smoltalk";

registerTextModel({
  modelName: "my-model",
  provider: "openai-compat", // must match the provider you call with (see below)
  inputTokenCost: 0.5, // USD per 1M input tokens
  outputTokenCost: 1.5, // USD per 1M output tokens
  cachedInputTokenCost: 0.05, // optional
  cacheCreationInputTokenCost: 0.625, // optional
  maxInputTokens: 128000, // required by the type, even if you only want pricing
  maxOutputTokens: 8192,
});

const messages = [userMessage("hello")];
const res = await textSync({
  model: "my-model",
  provider: "openai-compat",
  baseUrl: { openAiCompat: "https://my-endpoint/v1" },
  messages,
});
// res.value.cost is now populated from the rates above.
```

**Per-call only — `config.modelData`.** When you can't register globally (e.g.
per-tenant rates), pass a minimal blob for a single call. It layers over the
baseline exactly like a refresh blob:

```ts
import { textSync, userMessage, type ModelDataBlob } from "smoltalk";

const modelData: ModelDataBlob = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  hostedTools: [],
  models: [
    {
      type: "text",
      modelName: "my-model",
      provider: "openai-compat",
      maxInputTokens: 128000,
      maxOutputTokens: 8192,
      inputTokenCost: 0.5,
      outputTokenCost: 1.5,
    },
  ],
};

const messages = [userMessage("hello")];
await textSync({ model: "my-model", provider: "openai-compat", messages, modelData });
```

**The provider must match.** The registry is keyed by `type:provider:modelName`,
so the `provider` you register (or put in the blob) has to equal the `provider`
you pass at call time, and an entry in a blob must carry the same `type` as the
model it updates (`"text"` for a chat model, `"decision"` for a decision model).
An entry with another type is added as a separate model instead of updating the
existing one. An entry with no `type` updates the first model with its provider
and name, which is the one lookups return. Registering `my-model` under
`"openai-compat"` but calling it with `provider: "openrouter"` looks up a
different key, finds no price, and silently drops the `cost` field. When in
doubt, register under the same provider string you call with.

Overriding an entry that *is* in the catalog works the same way — merges are
field-by-field (see "Refreshing model data" above), so registering just
`inputTokenCost` / `outputTokenCost` for a known model updates only those fields
and leaves its limits and capabilities intact.

## Hosted tools catalog

Each cloud provider offers server-side "hosted" tools (web search, code
execution, file search, image generation). Smoltalk ships a catalog of what's
available and what it costs — query it with `getHostedTools()`:

```ts
import { getHostedTools, hostedToolPricingFor } from "smoltalk";

// Hosted tools usable with a given model (respects provider + model allowlists):
console.log(getHostedTools({ model: "claude-opus-4-8" }));

// All web-search tools across providers:
const search = getHostedTools({ category: "web_search" });

// Effective pricing for a tool on a specific model (applies per-model overrides):
const first = search[0];
if (first) {
  console.log(hostedToolPricingFor(first, "gemini-2.5-flash-lite"));
}
```

The catalog rides in the same refresh blob as model data, so `refreshModels()`
keeps it current. Local models (Ollama) have none.

### Using a hosted tool (web search)

Enable a provider's hosted web search on a call with `hostedTools` (a list of
capability names). It's separate from `tools` because hosted tools run
server-side — you can't intercept or gate them like your own functions.

```ts
import { textSync, type Message } from "smoltalk";

declare const messages: Message[];

const result = await textSync({
  model: "claude-opus-4-8",
  messages,
  hostedTools: ["web_search"],
});

// Normalized across providers, regardless of who ran the search:
if (result.success) {
  console.log(result.value.hostedToolResults);
  // [{ tool: "web_search", provider: "anthropic", queries: [...], sources: [...],
  //    citations: [...], callCount: 1, estimatedCost: 0.01 }]
}
```

Supported on Anthropic, Google, and OpenAI **Responses-API** models. Note that
smoltalk routes base GPT-5 / GPT-4o to Chat Completions, so on OpenAI hosted web
search is available only on the `openai-responses` models (the `*-pro` variants,
e.g. `gpt-5-pro`). Chat-only OpenAI models (`gpt-4o`, `gpt-5`) and local models
return a clear error — use a search *function* (e.g. the Brave/Tavily-backed
stdlib tools) as a regular `tool` instead.

`estimatedCost` is an upper-bound estimate (providers report usage counts, not
charges; free-tier allowances are ignored). Results are populated on `textSync`;
streaming text is unaffected but the streamed result does not include them yet.
On Google, web search can't be combined with structured output in one call.

## Registering custom providers

Smoltalk has one registration entry point per capability:

```ts
// example: skip-typecheck
import {
  success,                         // Result helper
  registerProvider,                // text generation (a class extending BaseClient)
  registerTranscriptionProvider,   // speech-to-text (a class extending BaseTranscriptionClient)
  registerSpeechProvider,          // text-to-speech (a class extending BaseSpeechClient)
  registerEmbeddingProvider,       // embeddings (a function)
  registerImageProvider,           // images (a function)
} from "smoltalk";

// Text: a class extending BaseClient (implements _textSync / _textStream)
registerProvider("my-llm", MyTextClient);

// STT/TTS: classes extending the audio base clients (see "Audio (STT/TTS)")
registerTranscriptionProvider("my-asr", MyTranscriptionClient);
registerSpeechProvider("my-tts", MySpeechClient);

// Embeddings: a function
registerEmbeddingProvider("my-embed", async (inputs, config) => {
  // read credentials from config (e.g. config.metadata), call your service
  return success({ embeddings: [...], model: config.model });
});

// Images: a function
registerImageProvider("my-image", async (input, config) => {
  return success({ images: [...], model: config.model });
});
```

Select a custom provider by passing `provider` in the call config
(`embed(input, { provider: "my-embed", model })`,
`image(input, { provider: "my-image", model })`). Built-in providers always take
precedence; a registered name that collides with a built-in is ignored. Custom
providers receive the full `config` and read their own credentials from it
(e.g. `config.metadata`).

Text, transcription, and speech are classes: a base class owns the shared
behavior (validation, cost, error handling) and the subclass implements only
the provider call. Embeddings and images are one-shot functions.

## Local models (llama-cpp)

Install the optional plugin and name the provider — no wiring code:

```bash
npm i smoltalk-llama-cpp
```

```typescript
import { textSync, userMessage } from "smoltalk";

const result = await textSync({
  provider: "llama-cpp",
  model: "/path/to/llama-3.gguf",
  messages: [userMessage("Hello!")],
});
```

smoltalk lazily imports and registers the plugin on the first `llama-cpp`
call; if the package is missing you get an install hint instead of a
resolution stack trace. Hosts with unusual layouts (e.g. a globally-installed
CLI with the plugin installed globally beside it) can hand smoltalk the
plugin's entry path explicitly and skip Node resolution:

```typescript
import { loadLlamaCpp } from "smoltalk";

const { resolveModel } = await loadLlamaCpp({
  entryPath: "/path/to/smoltalk-llama-cpp/dist/index.js",
});
// resolveModel downloads hf: URIs (and absolutizes existing local paths):
const modelPath = await resolveModel("hf:org/repo/model.gguf", "/models/cache");
```

`embed()` with `provider: "llama-cpp"` and a local `.gguf` path works the
same way and needs `smoltalk-llama-cpp` >= 0.5.0; the vector is computed in
process. See that package's README for the embedding caveats (dimension
truncation, one model file per role).

## Decision models

A decision model does not write text. You send it a state and a map of typed
questions, and it answers every question in one pass with probabilities.
TypeSafe's Jev is one. Laya is an open-weights model that speaks the same
protocol.

```typescript
import { decide } from "smoltalk";

const r = await decide(
  { subject: "Refund not received", body: "I cancelled two weeks ago..." },
  {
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
  },
  { model: "jev-latest" },
);
if (r.success) {
  r.value.answers.department; // { type: "choice", choice: "billing", confidence: 0.86, probabilities: {...} }
  r.value.answers.urgency;    // { type: "score", score: 1.2, confidence: 0.6, legend: {...}, probabilities: {...} }
  r.value.answers.churn;      // { type: "noul", noul: 0.1 }
}
```

The three question types:

- `noul` is a yes/no question. The answer is the probability of yes.
- `choice` picks one option from `criteria`, a map of option key to
  description. The answer is the key, a confidence, and a probability per
  option.
- `score` places the state on `criteria`, an ordered list of level
  descriptions. The answer is an expected level, which may be fractional, a
  confidence, a legend, and a probability per level.

Some models leave out `confidence`, `probabilities`, and `legend`, so all
three are optional in the answer types. Check before reading one:

```typescript
import { decide } from "smoltalk";

const r = await decide(
  "I was charged twice for my subscription.",
  {
    department: {
      type: "choice",
      instructions: "Which team should handle this?",
      criteria: { billing: "payments, refunds", support: "help, bugs" },
    },
  },
  { model: "jev-latest" },
);
if (r.success) {
  const department = r.value.answers.department;
  if (department.type === "choice" && department.confidence !== undefined) {
    console.log(department.choice, department.confidence);
  }
}
```

When a model does send one of these fields, `decide()` still checks it: a
confidence outside 0 to 1, or a probability for an option you did not offer,
fails the call.

The key comes from `config.apiKey.typesafe` or `TYPESAFE_API_KEY`. Cost is
priced from the registry entry of the model you asked for, so a model the
registry does not know has no cost.

To use a Laya server, run `laya-serve` and set `provider: "laya"`. Laya
needs no key. The address comes from `config.baseUrl.laya`, then
`LAYA_BASE_URL`, then `http://127.0.0.1:8000`:

```typescript
import { decide } from "smoltalk";

const r = await decide(
  "I was charged twice for my subscription.",
  { refund: { type: "noul", instructions: "Is the customer asking for money back?" } },
  { model: "laya", provider: "laya" },
);
```

Set `apiKey.laya` if your server sits behind a proxy that wants a key; it is
sent as a bearer token. The older way, `provider: "typesafe"` with
`baseUrl.typesafe` pointed at the server and any key, still works.

OpenRouter and Vercel AI Gateway also serve Jev over this protocol, so no
TypeSafe account is needed. To use OpenRouter, set `provider: "openrouter"`
and provide `OPENROUTER_API_KEY` or `config.apiKey.openRouter`:

```typescript
import { decide } from "smoltalk";

const r = await decide(
  "I was charged twice for my subscription.",
  { refund: { type: "noul", instructions: "Is the customer asking for money back?" } },
  {
    model: "jev-1.13",
    provider: "openrouter",
    apiKey: { openRouter: process.env.OPENROUTER_API_KEY },
  },
);
```

OpenRouter requests go to `https://openrouter.ai/api/v1/systemone`. Set
`baseUrl.openRouter` to override the API base URL, including its version
path; `decide()` appends `/systemone`. Without an explicit provider,
`jev-1.13` still defaults to TypeSafe.

Vercel's base URL is `https://ai-gateway.vercel.sh/typesafe` and its model
name is `typesafe-ai/jev`, which needs `provider: "typesafe"`.

### Other models through OpenRouter

OpenRouter serves many vendors' decision models over the same route, and the
registry knows them by their full OpenRouter slug, so no `provider` is
needed:

```typescript
import { decide } from "smoltalk";

const r = await decide(
  "I was charged twice for my subscription.",
  { refund: { type: "noul", instructions: "Is the customer asking for money back?" } },
  { model: "cloudflare/clef-flash" },
);
```

The key comes from `config.apiKey.openRouter` or `OPENROUTER_API_KEY`. Each
entry is priced from OpenRouter's list; see `decisionModels` in
`lib/models.ts` for the full set.

### OpenAI

OpenAI's Decisions API serves `gpt-6-luna`. Make the same call with that
model; the key comes from `config.apiKey.openAi` or `OPENAI_API_KEY`:

```typescript
import { decide } from "smoltalk";

const r = await decide(
  { subject: "Refund not received", body: "I cancelled two weeks ago..." },
  {
    department: {
      type: "choice",
      instructions: "Which team should handle this?",
      criteria: { billing: "payments, refunds", support: "help, bugs" },
    },
    churn: { type: "noul", instructions: "Likely to cancel?" },
  },
  { model: "gpt-6-luna" },
);
```

OpenAI's request and reply are shaped differently from Jev's. `decide()`
translates the questions on the way out and the answers on the way back, so
the result has the same shape either way. Each score answer's `legend` is
built from your own `criteria`, since OpenAI does not send one.

OpenAI can refuse to answer a question. A refusal of any question fails the
whole call, and the error names every refused question. The request may
still be billed.

The cost shown is priced at the uncached input rate. OpenAI discounts cached
input tokens, so the real cost can be lower, and `usage` does not split out
cached tokens.

OpenAI enforces some limits that `decide()` does not check: 2 to 10 score
levels, 2 to 255 choices, and unique choice keys. A request that breaks one
fails with OpenAI's 400, carried as `status`.

### Local models through llama.cpp

Install the optional plugin, then pass a local `.gguf` path as the model and
`provider: "llama-cpp"`. The model runs in process, with no server:

```bash
npm i smoltalk-llama-cpp
```

```typescript
import { decide } from "smoltalk";

const r = await decide(
  "I was charged twice for my subscription.",
  { refund: { type: "noul", instructions: "Is the customer asking for money back?" } },
  { model: "/path/to/Qwen3.5-0.8B.Q8_0.gguf", provider: "llama-cpp" },
);
```

Any small chat model works: node-llama-cpp reads how likely each answer is,
so no dedicated decision model is needed. The state and the questions must
fit in 4,096 tokens, or the call fails. The probabilities are not calibrated
the way a dedicated model's are, so pick a confidence floor by testing on
your own data. A local model has no price, so the result has no `cost`. See
the smoltalk-llama-cpp README for recommended models and caveats.

### Adding a provider

A decision provider is a function. It sends the request and returns the
parsed answers and token counts; `decide()` checks the questions before
calling it, then checks the answers and prices the call:

```ts
// example: skip-typecheck
import { decide, registerDecisionProvider, success } from "smoltalk";

registerDecisionProvider("my-decider", async (state, questions, config) => {
  // read credentials from config (e.g. config.metadata), call your service
  return success({
    answers: { refund: { type: "noul", noul: 0.93 } },
    usage: { inputTokens: 120, outputTokens: 0 },
  });
});

const r = await decide(state, questions, { provider: "my-decider", model: "v1" });
```

Built-in providers always take precedence: a registration under `typesafe`,
`openrouter`, `laya`, or `openai` is ignored. The one exception is
`llama-cpp`: a provider registered under that name is used instead of
loading the plugin, as with `embed()`. `hasDecisionProvider` and
`unregisterDecisionProvider` work like their embedding twins.

## Audio (STT/TTS)

Three audio primitives. `transcribe()` (speech-to-text) and `speak()`
(text-to-speech) are async and return `Result<T>` (never throw). `audioPart()`
(attach audio to a chat message) is different: it's a synchronous plain-object
constructor, not a `Result`-returning call — see "Audio in chat" below.

`transcribe()` and `speak()` support **OpenAI**, **Groq** (OpenAI-compatible
endpoints), and **Google Gemini** (native multimodal). For any other provider
that exposes OpenAI-shaped `/audio/*` endpoints, use the generic
**`openai-compat`** provider with `baseUrl` (mirrors the chat client). Anthropic,
OpenRouter, and Ollama have no audio endpoints and return a `Failure`.

`speak()` also supports **`mlx`**: a local MLX speech server at `baseUrl.mlx`,
`MLX_BASE_URL`, or `http://127.0.0.1:8080/v1`. No API key, no retries, zero
cost, and `"wav"` by default.

```ts
// example: skip-typecheck
// Groq STT (OpenAI-compatible; provider inferred from the model)
await transcribe(src, { model: "whisper-large-v3" });

// Gemini STT (native multimodal — a general Gemini model transcribes)
await transcribe(src, { model: "gemini-2.5-flash", provider: "google" });

// Groq TTS → WAV by default
await speak("Hello", { model: "canopylabs/orpheus-v1-english", voice: "troy" });

// Gemini TTS → raw PCM by default; format: "wav" wraps it in a WAV header.
// Gemini has no numeric `speed` (rejected) and produces PCM/WAV only.
await speak("Hello", {
  model: "gemini-3.8-flash-tts", voice: "Kore",
  provider: "google", format: "wav",
});

// Any OpenAI-compatible /audio endpoint (vLLM, LiteLLM, a proxy, …)
await transcribe(src, {
  model: "whisper-1",
  provider: "openai-compat",
  apiKey: { openAiCompat: "..." },       // or OPENAI_COMPAT_API_KEY
  baseUrl: { openAiCompat: "https://my-proxy/v1" }, // or OPENAI_COMPAT_BASE_URL
});
```

### Speech-to-text

```ts
import { transcribe } from "smoltalk";

const result = await transcribe(
  { kind: "path", path: "./meeting.mp3" },
  { model: "whisper-1" },
);
if (result.success) {
  console.log(result.value.text);
}
```

Baked-in STT models: `whisper-1` (OpenAI) and `whisper-large-v3` /
`whisper-large-v3-turbo` (Groq); Gemini transcribes with a general model such as
`gemini-2.5-flash`. Options: `language`, `prompt`,
`timestampGranularity` (`"segment"` | `"word"`), `maxBytes` (a safety limit —
the effective cap is the smaller of your limit and the model's declared upload
cap, 25 MB for `whisper-1`). The result carries `text` plus optional
`language`, `durationSeconds`, `segments`, `words`, `usage`, and `cost`.

Model constraints (accepted MIME types, upload cap, per-minute price) live in
the model registry, not in code — a model you add via `registerModelData` /
`config.modelData` is validated against whatever its data block declares, and
a model with no registry entry skips validation entirely (the provider is then
the authority).

Register a custom provider as a class:

```ts
// example: skip-typecheck
import { BaseTranscriptionClient, registerTranscriptionProvider, success } from "smoltalk";

class AcmeTranscription extends BaseTranscriptionClient {
  protected async _transcribe(data: Uint8Array, mimeType: string) {
    // call your API with this.config.apiKey; map the response
    return success({ text: "..." });
  }
}
registerTranscriptionProvider("acme", AcmeTranscription);

// then: transcribe(source, { model: "acme-1", provider: "acme", apiKey: { acme: "..." } })
```

The base class owns blob loading, model-data validation, cost, and the
redacting error boundary; `_transcribe()` is only the SDK call + response
mapping.

### Text-to-speech

```ts
import { speak } from "smoltalk";
import { writeFile } from "node:fs/promises";

const result = await speak("Hello from smoltalk.", {
  model: "tts-1",
  voice: "alloy",
});
if (result.success) {
  await writeFile("out.mp3", result.value.audio); // caller owns the bytes
}
```

`tts-1` and `tts-1-hd` are the only baked-in models in v1. `voice` is
required. Options: `format` (OpenAI accepts `"mp3"` | `"opus"` | `"aac"` |
`"flac"` | `"wav"` | `"pcm"`, default `"mp3"`; a custom provider may accept
other strings), `speed`, and `instructions`. `instructions` is free-text
guidance on how the speech should sound (`"Alarmed and urgent."`). It is passed
through as-is by the OpenAI-shaped providers (`openai`, `groq`, `openai-compat`,
`mlx`); whether the model reads it is up to the model (`gpt-4o-mini-tts` does,
`tts-1` does not). The `google` provider ignores it. Limits are declared per model in the registry —
for `tts-1`/`tts-1-hd` that's a 4096-code-point input cap, a 0.25–4.0 speed
range, and the format list above; exceeding any of them returns a `Failure`
before the request is sent. The returned `audio` is a `Uint8Array` you own —
write it to disk, stream it, whatever you like. When `format` is `"pcm"`,
`result.pcm` describes the raw stream (for OpenAI:
`{ sampleRateHz: 24000, sampleFormat: "s16le", channels: 1 }`).

Register a custom provider as a class, mirroring transcription:

```ts
// example: skip-typecheck
import { BaseSpeechClient, registerSpeechProvider, success } from "smoltalk";

class AcmeSpeech extends BaseSpeechClient {
  protected async _speak(text: string) {
    // call your API with this.config.apiKey / this.config.voice
    return success({ audio: new Uint8Array(), mimeType: "audio/mpeg" });
  }
}
registerSpeechProvider("acme", AcmeSpeech);
```

As with transcription, per-model constraints come from the model registry
(`registerModelData` / `config.modelData`), so a custom model's caps, speed
range, and formats are data, not code.

### Audio in chat

`audioPart()` attaches an audio clip to a `userMessage`, for models that
accept audio input directly (as opposed to transcribing it first).
`audioPart()` itself is a synchronous constructor that builds a content part
— it always returns an `AudioPart`, never a `Result`, and it can't fail:

```ts
import { textSync, userMessage, audioPart } from "smoltalk";

const messages = [
  userMessage([
    "What's being said in this clip?",
    audioPart({ kind: "path", path: "./clip.wav" }),
  ]),
];

const resp = await textSync({ messages, model: "gpt-audio-1.5" });
```

In v1 this only works with `gpt-audio-1.5` on the OpenAI Chat Completions
provider (not `openai-responses`, and not other providers). Validation
happens later, when the message is sent via `textSync`/`textStream` — an
unsupported provider, a model without audio input, or audio that isn't
`mp3`/`wav` surfaces as a `Failure` from that call, not from `audioPart()`
itself. Audio is inlined as base64, not uploaded via the Files API.

## In the browser

smoltalk bundles for the browser. A bundler run for the browser (Vite,
webpack with `target: "web"`, esbuild with `--platform=browser`) picks the
browser side of smoltalk's `#platform` and `#ollama` imports on its own;
there is no separate entry point and no flag. With esbuild, mark Node
builtins external, because `@anthropic-ai/sdk` lazily imports `node:fs` on
the path it takes when no API key is passed (Vite does this for you):

```sh
esbuild app.ts --bundle --platform=browser --format=esm --external:node:*
```

Differences from Node:

- There are no environment variables. `env` reads as unset, nothing
  throws, and a client built without a key fails with the SDK's own
  missing-key error. Pass keys in `apiKey`.
- A `{ kind: "path" }` attachment throws: "readFileBytes is not available
  in a browser build of smoltalk."
- `refreshModels` accepts `https:` URLs only; a `file:` URL fails the
  same way, from `readTextFromFileUrl`.
- `loadLlamaCpp` fails: it loads a native module. Without `entryPath` the
  error is the loader's "Failed to load smoltalk-llama-cpp", wrapping the
  browser's refusal to resolve the bare specifier; with `entryPath` it is
  `pathToFileUrl`'s. Local inference in a browser is the `smoltalk-webllm`
  plugin.

The `openai` and `@anthropic-ai/sdk` clients are constructed with
`dangerouslyAllowBrowser: true`. That flag exists because a key sent to a
browser is visible to anyone who can open the page. For a production app,
keep the key on a server. The built-in OpenAI, Anthropic, and Google
clients take no base URL, so the browser side reaches such a server as an
OpenAI-compatible endpoint: `provider: "openai-compat"` with
`baseUrl.openAiCompat` set to the proxy, and the proxy holding the real
key.

## Limitations
Smoltalk has support for a limited number of providers right now, and is mostly focused on the stateless APIs for text completion, though I plan to add support for more providers as well as image and speech models later. Smoltalk is also a personal project, and there are alternatives backed by companies:

- Langchain
- OpenRouter
- Vercel AI

## Contributing
Contributions are welcome. Any of the following contributions would be helpful:
- Adding support for API parameters or endpoints
- Adding support for different providers
- Updating the list of models
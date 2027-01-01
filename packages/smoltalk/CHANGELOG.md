# Changelog

## smoltalk 0.24.3 (2027-01-01)

Update models.
List the chat models loaded in memory.

## smoltalk 0.24.1 (2026-12-24)

Update models.

## smoltalk 0.24.0 (2026-12-20)

### Added

- `toolChoice` (`"auto"`, `"none"`, `"required"`, or `{ tool }`) says whether the model may, must, or must not call a tool. Models that refuse a forced call, such as `claude-opus-5-5` and `claude-sonnet-5-5`, return a failure before anything is sent.
- `timeoutMs` is one deadline for the whole call, retries and streaming included. If the timeout gets triggered, the call throws a `SmolTimeoutError`.
- use `maxRetries` to set how many times the provider's SDK retries a failed request, and use `headers` to add HTTP headers to every request. Headers can't replace the credential.
- `reasoningEffort` now also takes `none`, `minimal`, `xhigh`, and `max`.
- set `isError` on tool messages to tell Anthropic and Gemini that the tool failed.
- `ToolCall.invalidArguments` holds the text of tool arguments that weren't a JSON object, such as a call cut off partway.
- `TokenUsage.reasoningTokens` tracks how many of the output tokens were spent on reasoning.

### Changed

- Removed the `hooks` and `numSuggestions` options, which did nothing.
- `temperature` now takes effect on Chat Completions, OpenRouter, Gemini, and Ollama, where it was silently dropped. Replies may change if you already set it.
- `rawAttributes` can no longer replace fields smoltalk builds, such as the model, messages, or token cap. Those are left out with a warning.
- OpenAI Responses: system messages now go in `input` instead of `instructions`, so a system message that changes no longer breaks the prompt cache for the whole chat.
- Reasoning now streams as it is written on OpenAI, OpenRouter, and Anthropic. Anthropic used to send one `thinking` chunk per block; now it sends several, with the `signature` on a last, empty one.
- A refusal from OpenAI is now the `output`, with `stopReason: "content_filter"`, as on Anthropic. Strict mode returns a refusal without checking it against the schema, so check `stopReason` first.
- A failed Responses reply and a blocked Gemini prompt now throw instead of looking like empty answers.

### Fixed

- A stream that is aborted or dropped partway no longer looks like a finished reply. A dropped one throws a "stream ended" error, except on `openai-compat`, which only warns.
- Errors are sorted the same way for every provider. A Gemini per-minute token limit is no longer reported as a full context window, and OpenRouter context overflows and used-up credit are recognized.
- Usage and cost now include OpenAI cache writes, strict-mode retries, streamed Gemini searches, and Responses replies that stopped at the token limit.
- Strict mode now validates the last retry too, and `numRetries: 0` means no retries.
- Anthropic: sync calls work with `maxTokens` above about 21,000, the thinking budget is lowered to fit under `maxTokens`, and a failed web search no longer throws an error.
- Gemini and Ollama: streams no longer lose one of two parallel calls to the same tool.
- Gemini: with both tools and a `responseFormat`, the model's first answer is now included in the second request.
- Ollama: tool parameters are now sent to the model, and past tool calls are sent in the right format.
- Recursive tool schemas keep their `$defs`.

## smoltalk 0.23.2 (2026-12-17)

### Added

- `PromptResult.commentary` holds the progress notes an OpenAI model writes before its answer, and `phase` holds OpenAI's label for the message in `output`. `openai-responses` and `openai-subscription` only.
- Pass `commentary` and `phase` to `assistantMessage()` to send the notes back to the model, labeled, so it doesn't take them for finished answers.
- `priceChange` now works for decision and text-to-speech models too, so scheduled price changes are applied on the right date.
- New models: `gpt-6.3-astra`, `jev-1.16` (under `typesafe` and `openrouter`), `jev-preview`, and ten more OpenRouter decision models.

### Changed

- With the Responses API, `output` no longer includes progress notes when the reply also has an answer. They stream as `commentary` chunks instead of `text`.
- A Responses reply that searched the web now goes back to the model whole, so it knows it already searched. Older versions of smoltalk can't load a message saved with the new `responsesOutput` reasoning record.
- Disabled the three Gemini text-to-speech previews that shut down on December 18 (use `gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts`), and removed `liquid/d1.2-ultra`, `nace-ai/drex-v2.0`, and `nace-ai/drex-v1.5`, which OpenRouter no longer serves.

### Fixed

- `openai-subscription` now finds models listed under `openai-responses`, such as `gpt-6.2-astra`, and its replies include `hostedToolResults` for web searches.

## smoltalk 0.23.1 (2026-12-14)

Read Responses streams as raw events for a chatgpt subscription.

## smoltalk 0.23.0 (2026-12-14)

Add openai-subscription provider for ChatGPT plan usage

## smoltalk 0.22.0 (2026-12-12)

- update models
- fix bug in uploadFile
- add support for hidden tools

## smoltalk 0.21.4 (2026-12-10)

Gemini: don't reject a function call with no thought signature

## smoltalk 0.21.3 (2026-12-02)

### Added

- `reasoningSummary: true` on `SmolConfig` asks for a summary of the model's reasoning, on `openai-responses`, `anthropic`, and `google`. It never turns thinking on by itself, and is off by default because OpenAI does not always send a summary.
- `PromptResult.reasoning` now holds the reasoning text for every provider, filled from the thinking blocks when the provider did not set it.
- OpenRouter: requests to `anthropic/` models now get prompt-cache breakpoints, the same three the native Anthropic client sets. `caching: { enabled: false }` turns this off, and tokens written to the cache are reported as `cacheCreationInputTokens`.

### Changed

- Updated model data (2026-11-28): three new OpenRouter decision models, `liquid/d1` and `liquid/d1.1` removed, refreshed pricing, and corrected input limits.

### Fixed

- Anthropic: a reply with thinking around a hosted web search, or with redacted thinking, now goes back to the model unchanged instead of rebuilt, which the API refused. It is kept as an `anthropicContent` reasoning record.

## smoltalk 0.21.2 (2026-11-19)

Updated models.

## smoltalk 0.21.1 (2026-11-10)

### Added

- A model's reasoning is now sent back to it on the next request. Each reply's reasoning comes back as `PromptResult.reasoningRecord`.
- Covers OpenRouter (`reasoning_details` or `reasoning`), compatible servers that return `reasoning_content` (vLLM, DeepSeek, Kimi), and the OpenAI Responses API, which now asks for encrypted reasoning items on reasoning models. Ollama and llama-cpp are not covered yet.
- `replayReasoning: false` on `SmolConfig` turns this off. It never removes Anthropic or Google thinking blocks, which those providers require during tool use.

### Changed

- Anthropic and Google thinking blocks now record the provider that made them, and a block from a different provider is not sent. Blocks saved before this change have no provider and are always sent.
- `PromptResult.reasoning` is now just the reasoning text for logs; `reasoningRecord` is the form that goes back to the model.

## smoltalk 0.21.0 (2026-11-09)

### Added

- `decide()` providers: `openai` (OpenAI's Decisions API, `gpt-6-luna`), `laya` (a local Laya server, no key needed), and `llama-cpp` (a local `.gguf` chat model run in process, with smoltalk-llama-cpp 0.9.0 or later). All APIs are normalized to Jev's API.
- `registerDecisionProvider()` adds a custom decision provider, with `hasDecisionProvider` and `unregisterDecisionProvider` alongside. `decide()` still checks the questions, checks the answers, and prices the call around it.
- Adds info on 27 decision models that OpenRouter serves (Clef Flash and others), keyed by their OpenRouter slug. `DecideConfig` also gains `metadata` for provider settings.

### Changed

- `confidence`, `probabilities`, and `legend` are now optional on choice and score answers, since some models leave them out. When they are sent, they are still checked.
- The model registry is keyed by `type:provider:modelName`, so one provider can list a text and a decision model under the same name. A `modelData` entry with no `type` updates the first model with its provider and name.

### Fixed

- when a registered provider throws or returns no answers, or when the state cannot be serialized, `decide()` returns a failure instead of rejecting.

## smoltalk 0.20.2 (2026-10-30)

- Messages can contain arbitrary metadata.

## smoltalk 0.20.1 (2026-10-28)

- Repair tool call args.

## smoltalk 0.20.0 (2026-10-28)

### Added

- New models in the registry: `gpt-6.1-terra`, `claude-haiku-5-5`, `gemini-4-argon`, `gemini-nano-banana-2.1`, and `jev-1.14` (under `typesafe` and `openrouter`).
- OpenRouter: streamed calls now return `hostedToolResults` for web search
- Openrouter: we now get search count from `usage.server_tool_use`

### Changed

- OpenRouter web search: a request with function tools now uses the `openrouter:web_search` server tool, so the model decides when to search instead of searching on every round of a tool loop. A request without function tools still uses the `web` plugin, which works with models that can't call tools.
- Google: Gemini 3+ models get `reasoningEffort` as `thinkingConfig.thinkingLevel` instead of a thinking budget, since `gemini-4-argon` rejects budgets. An explicit `thinking.budgetTokens` is still sent as given.
- Anthropic and OpenAI Responses: `temperature` is dropped with a warning for models the registry marks `temperatureSupported: false`, which would otherwise return a 400.
- `o1`, `o3-mini`, `o4-mini`, `gpt-4.1-nano`, `gpt-image-1`, `gemini-3.7-flash`, and `gemini-3.5-flash` are now marked disabled. Pricing, limits, and shutdown dates refreshed across the registry (model data update of 2026-10-26).

## smoltalk 0.19.0 (2026-10-26)

### Added

- OpenRouter: new `openRouter.provider` config chooses which companies may serve a model (`order`, `only`, `ignore`, `allowFallbacks`, etc.), mirroring OpenRouter's provider routing options.
- OpenRouter: `PromptResult` gains `servedBy` (company that ran the model) and `reasoning` (unsigned reasoning text), in both sync and stream. `reasoning` is kept apart from `thinkingBlocks` and never sent back to a model.

## smoltalk 0.18.0 (2026-10-15)

- Billing fix: Bill Gemini thinking tokens, and long-context rates, in cost estimates
- Keep tool message content as saved when rebuilding from JSON

## smoltalk 0.17.0 (2026-10-13)

### Added

- smoltalk bundles for the browser. `esbuild --platform=browser`, Vite, and webpack with `target: "web"` pick the browser side of two new `imports` entries in `package.json`: `#platform` (file and environment reads) and `#ollama` (`ollama/browser`). The package has one entry point and one set of types on both platforms. A browser bundle needs Node builtins marked external (`--external:node:*` for esbuild; Vite does it on its own), because `@anthropic-ai/sdk` lazily imports `node:fs` on the path taken when no API key is passed. `pnpm check:browser` bundles the package and fails on any Node import in smoltalk's own files; CI runs it.
- In a browser, these throw: a `{ kind: "path" }` attachment, `refreshModels` with a `file:` URL, and `loadLlamaCpp`. Environment variables read as unset, so a browser caller passes API keys in `apiKey`. See "In the browser" in the README.

### Changed

- The `openai` and `@anthropic-ai/sdk` clients are constructed with `dangerouslyAllowBrowser: true`. The flag does nothing in Node. In a browser it means a key passed to smoltalk is visible to whoever can open the page; a production browser app keeps the key on a server and reaches it with the `openai-compat` provider and `baseUrl.openAiCompat` (the built-in OpenAI, Anthropic, and Google clients take no base URL).
- `Buffer` is gone from the library. Bytes are `Uint8Array` everywhere; `NormalizedBlob.data`, generated image data, and speech audio were already typed that way, and the values are now plain `Uint8Array`s rather than `Buffer`s. A caller that passed a `Buffer` still type-checks (`Buffer` is a `Uint8Array`); a caller that called `Buffer` methods on returned data must wrap it with `Buffer.from(data)`.
- Base64 decoding (a `{ kind: "base64" }` BlobRef, embeddings, generated images, speech) accepts standard base64 and base64url, padded or not, and throws on any other character. `Buffer` skipped characters it did not recognise.

## smoltalk 0.16.0 (2026-10-03)

### Added

- New models in the registry: `claude-opus-5-5`, `claude-sonnet-5-5`, `gpt-6-sol`, `gpt-6-luna`, `gpt-6.1-sol`, `gpt-image-2`, `gpt-image-2.5-sunburst`, `gpt-transcribe`, `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts`, `gemini-3-pro-image`, and `gemini-embedding-2`.
- Embeddings models can now be marked `disabled`, like other model types.

- A local model can't handle tool calls + structured output in the same call, so the `mlx` client makes a call with both tools and a `responseFormat` as two requests. You can set `responseFormatOptions.separateFromTools` to false to disable this and just make one request.
- When a strict reply fails validation, the retry repeats only the second request. A repeated tool round would let the model answer the request to fix its JSON with a tool call, and a tool that had already run would run again.
- If the second request comes back with no text (a server that ignores `tool_choice: "none"` can return a tool call there), the model's answer from the first request is used. A strict call then fails validation on it and retries, where it used to throw.
- `separatesStructuredOutput`, `toolsThenStructuredOutput`, and `STRUCTURED_FOLLOW_UP` are exported for provider plugins with the same limit.

### Changed

- Pricing, token limits, and descriptions refreshed across the model registry (model data updates of 2026-09-27 and 2026-10-01).
- `gemini-2.5-flash-image` and `gemini-embedding-2-preview` (shut down 2026-08-10; use `gemini-embedding-2`) are now marked disabled.

## smoltalk 0.15.3 (2026-09-26)

### Added

- Support OpenRouter decision models with native provider settings

## smoltalk 0.15.2 (2026-09-26)

### Added

- support for logprobs

## smoltalk 0.15.1 (2026-09-26)

### Added

- `rawData` field on all messages.

## smoltalk 0.15.0 (2026-09-26)

### Added

Add support for decision models (eg Jev, Laya).

## smoltalk 0.14.2 (2026-09-21)

### Added

- New models in the registry: `gpt-6-astra` (OpenAI, 1M context) and `gemini-3.1-flash-tts-preview` (Google TTS).

### Fixed

- OpenAI long-context pricing now kicks in at 272K input tokens, not 200K (gpt-5.x and gpt-6 families).

### Changed

- Refreshed throughput (`outputTokensPerSecond`) across OpenAI and Anthropic models; added it for `claude-fable-5-1` and `claude-opus-5`.
- Hosted tool pricing: Anthropic code execution free allowance is 1,550 container-hours/month (5-min minimum per container); Google Maps grounding is $14 per 1,000 queries with 5,000 free grounded prompts/month.

## smoltalk 0.14.1 (2026-09-15)

### Added

- `speak()` now supports `provider: "mlx"` — a local MLX speech server at `baseUrl.mlx`, `MLX_BASE_URL`, or `http://127.0.0.1:8080/v1`.
- `instructions` on `speak()` lets you give free-text guidance on how the speech should sound (`"Alarmed and urgent."`). This is used by some models (eg Qwen-TTS). It is passed through as-is by the OpenAI-shaped providers (`openai`, `groq`, `openai-compat`, `mlx`). The `google` provider ignores it.

### Fixed

- `config.maxTokens` is now actually sent by every client. Google gets `maxOutputTokens`, Ollama `options.num_predict`, OpenAI `max_completion_tokens` (its reasoning models reject the deprecated `max_tokens`), and OpenAI-compatible servers `max_tokens`, which is the field they reliably accept.

### Changed

- OpenRouter no longer injects the deprecated `usage: { include: true }`. `usage.cost` comes back on every response without needing this.

## smoltalk 0.14.0 (2026-09-14)

### Added

- `embed()` support for mlx and llama-cpp providers.
- Added `hasEmbeddingProvider(name)` and `unregisterEmbeddingProvider(name)`.

### Fixed

- Embeddings through any OpenAI-shaped backend with a custom base URL (`mlx`, `deepinfra`, `litellm`, `openai-compat`) now request float encoding, and a base64 reply is decoded either way. The OpenAI SDK asks for base64 by default and decodes the reply as base64 unconditionally, so a server that ignored the field and returned float arrays came back as empty vectors. Real OpenAI keeps the SDK default.

## smoltalk 0.13.2 (2026-09-10)

### Fixed

- Google: structured output with a union of literals (Zod `z.union([z.literal(...), ...])`, emitted as `anyOf` of `const`) no longer comes back as free text. Gemini's `responseJsonSchema` silently ignores `const` but honours `enum`, so the Google client now rewrites `const` to `enum` and collapses a same-typed anyOf-of-enums into one enum before sending.
- Google: dropping the response format on a streaming request that also carries tools is now logged at `warn` instead of `debug`, so it shows up under the default log level.

## smoltalk 0.13.1 (2026-09-09)

### Fixed

- For Anthropic, retry the bare "Invalid request data" 400 as transient

## smoltalk 0.13.0 (2026-09-07)

### Added

- `provider: "mlx"` — a client for an MLX server on localhost (`mlx_lm.server`). Defaults to `http://127.0.0.1:8080/v1`, needs no API key, reports zero cost. Set `baseUrl.mlx` or `MLX_BASE_URL` for another port.

## smoltalk 0.12.0 (2026-08-23)

### Added

- `resolveModelForProvider(provider, modelName, modelData?)` — provider-keyed model lookup that falls back to the catalog family for known API-variant providers (`openai-responses` → `openai`). Exact provider entries still win.

### Fixed

- Cost is no longer silently dropped for clients configured with `provider: "openai-responses"` on models cataloged under `"openai"` (e.g. `gpt-5-mini`). `Model.calculateCost` and `modelSupportsInputModality` now use the family fallback above.

## smoltalk 0.11.1 (2026-08-12)

### Changed

- Requires `smoltalk-llama-cpp` >=0.3.0 for the llama-cpp provider.

## smoltalk 0.11.0 (2026-08-11)

### Added

- `provider: "llama-cpp"` now auto-loads the optional `smoltalk-llama-cpp` package on first use — install the plugin and local models work with no `registerProvider` wiring. `smoltalk-llama-cpp` is declared as an optional peer dependency (which is also what makes the import resolvable under pnpm's strict layout).
- `loadLlamaCpp({ entryPath? })` — explicit loader for hosts whose plugin install is not resolvable from smoltalk (e.g. globally-installed CLIs). Returns the plugin module (`LlamaCPP`, `resolveModel`); an existing `llama-cpp` registration is left untouched.
- `hasProvider(name)` — true when a custom provider is registered under `name`.
- `type LlamaCppModule` — structural type of the plugin's module.

### Changed

- `getClient` with unknown provider `"llama-cpp"` now explains auto-loading and points at `loadLlamaCpp()` instead of the generic registerProvider hint.
- Requires `smoltalk-llama-cpp` >=0.2.0 for the llama-cpp provider; a 0.1.x install is rejected at load time with an explicit upgrade message.

## smoltalk 0.10.1 (2026-08-09)

- Audio: cancellation (abortSignal) for transcribe / speak

## smoltalk 0.10.0 (2026-08-09)

### Added

- `transcribe()` — speech-to-text via OpenAI `whisper-1`. Returns `text` plus optional `language`, `durationSeconds`, `segments`/`words` timestamps, and per-minute `cost`.
- `speak()` — text-to-speech via OpenAI `tts-1`/`tts-1-hd`. Returns caller-owned audio bytes (mp3/opus/aac/flac/wav/pcm, default mp3) plus per-character `cost`.
- `audioPart()` for sending audio attachments in a `userMessage`.

### Changed

- Make cost lookup provider-aware: `getClient()` injects the resolved provider.
- `SmolConfig.apiKey` and `EmbedConfig.apiKey` now accept arbitrary provider names, so you can pass keys for custom-registered providers.
- Refreshed the model catalog: GPT-5.6 Terra/Luna pricing reflects the July 30, 2026 price cut.

## smoltalk 0.9.0 (2026-07-24)

### Fixed

- Gemini tool-result pairing: tool results are now matched to their calls regardless of the order the caller supplies them, so results arriving in completion order can no longer be mispaired (tool A's answer feeding tool B). The request builder reorders each round to call order, and function-call ids now round-trip on both sides.

### Changed

- `ToolCall.tool_call_id` is now populated for non-streaming Gemini responses (previously always `""`), enabling id-based call/response pairing. The streaming path is unchanged.

## smoltalk 0.8.4 (2026-07-21)

### Added

- Claude Sonnet 5 (`claude-sonnet-5`) and Claude Fable 5 (`claude-fable-5`) added to the model catalog, with pricing, 1M context / 128K output limits, and adaptive-thinking metadata.
- Documented how to price a model that isn't in the baked-in catalog — `registerTextModel`, global `registerModelData`, and per-call `config.modelData` — in a new "Custom models & pricing" README section.

## smoltalk 0.8.3 (2026-07-15)

### Added

- `PromptResult` now carries `stopReason` — a provider-normalized reason the turn ended (`stop`, `length`, `tool_use`, `content_filter`, `stop_sequence`, `pause`, `other`) — plus `rawStopReason` with the untouched provider value. Populated across OpenAI (chat + Responses), Anthropic, Google, and Ollama, on both sync and streaming results.

### Fixed

- `z.any()`/`z.unknown()` in a structured-output or tool schema no longer sends a bare `{}` that providers reject: a nested `any` is coerced to `{"type":"string"}`, and a whole-schema `any` drops structured output so the model returns free text.

## smoltalk 0.8.2 (2026-07-14)

### Added

- Anthropic structured output now uses the provider-native `output_config.format` (json_schema) when `responseFormat` is set — the analog of the OpenAI client's `response_format`, and it composes with function tools in the same request. Legacy `claude-3.x`/`2.x` models fall back to prompt-based output.
- Anthropic streaming now emits web search queries as live `web_search` StreamChunks the moment each search block completes, matching the non-streaming path.

### Fixed

- Gemini 3: the final answer no longer leaks into `thinkingBlocks`. Thinking parts are now identified by `thought: true` (not the presence of a `thoughtSignature`, which Gemini 3 also puts on the answer). `thinking.enabled` also now requests thought summaries so `thinkingBlocks` is actually populated.
- Structured-output strict path strips ` ```json ` code fences before `JSON.parse`, so a fenced reply parses on the first attempt instead of burning a retry.
- Gemini combining hosted web search with function tools is gated by model support: only Gemini 3+ allows it, and older models now get a clear error instead of a cryptic provider 400.

## smoltalk 0.8.1 (2026-07-02)

### Fixed

- For Anthropic only, two or more user messages in a row are now merged into one message to satisfy Anthropic's strict user/assistant alternation.

## smoltalk 0.8.0 (2026-07-01)

### Fixed

- Gemini hosted web search combined with function calling no longer 400s: the request now sets `includeServerSideToolInvocations` so built-in tools are accepted alongside function declarations.
- Gemini 3 thought signatures are round-tripped on function-call parts (sync and streaming), so multi-turn tool use no longer fails with a missing `thought_signature`.

### Changed

- Bumped provider SDKs and shared deps: `@anthropic-ai/sdk` 0.78→0.109, `@google/genai` 1.x→2.x, `openai` 6.15→6.45, plus `zod`, `node-llama-cpp`, and `@mlc-ai/web-llm`.

## smoltalk 0.7.1 (2026-07-01)

### Added

- `redactAttachments()` is now exported: deep-copies a value with attachment payloads (base64 / data URIs) summarized, so logs and observability never carry large media blobs.

## smoltalk 0.7.0 (2026-07-01)

### Added

- Image and PDF attachments on user messages: `imagePart()` and `filePart()` builders let a `userMessage` carry an image or PDF.
- Provider Files API: `uploadFile()`, `deleteFile()`, and `registerFileProvider()` upload a file once to OpenAI, Anthropic, or Google and reference it by id as an attachment. Uploaded files persist until you call `deleteFile()`.
- `getAllModels()` to enumerate the baked-in model catalog.

### Changed

- Hosted-tool validation errors now hint that OpenAI models can reach hosted tools through the `openai-responses` provider when the call is on the base `openai` provider.

## smoltalk 0.6.0 (2026-06-29)

### Added

- Four built-in providers for hosted OpenAI-compatible models — `openrouter`, `deepinfra`, `litellm`, and `openai-compat` — covering OpenRouter.ai, DeepInfra, a self-hosted LiteLLM proxy, and any OpenAI-shape backend (vLLM, TGI, LM Studio, etc.). Pass `provider:` explicitly since these model ids aren't in the registry; cost is read from each provider's reported usage where available.
- `embed()` and `image()` work on the new providers where the backend supports them (e.g. DeepInfra/LiteLLM embeddings), returning a clear `failure(...)` for unsupported combinations instead of silently dropping the call.
- Per-provider `baseUrl` config for custom endpoints. `openrouter`/`deepinfra` defaults are baked in; `litellm`/`openai-compat` require an explicit URL (or `LITELLM_BASE_URL` / `OPENAI_COMPAT_BASE_URL`).

### Changed

- **Breaking:** API keys are now nested under a single `apiKey` object. The flat `openAiApiKey`, `googleApiKey`, `anthropicApiKey`, and `ollamaApiKey` fields are removed — use `apiKey: { openAi, google, anthropic, ollama, openRouter, deepInfra, liteLlm, openAiCompat }`. Env-var fallbacks (`OPENAI_API_KEY`, etc.) are unchanged.
- **Breaking:** `ollamaHost` is removed; set the Ollama server URL via `baseUrl.ollama` instead (still falls back to `$OLLAMA_HOST`).

## smoltalk 0.5.1 (2026-06-29)

### Fixed

- Hosted-tool validation now respects the `provider` override, so requesting `hostedTools: ["web_search"]` on an OpenAI chat model routed through `provider: "openai-responses"` is no longer wrongly rejected. Cost estimation honors the producing provider too, so web-search cost is no longer silently dropped for these calls.

## smoltalk 0.5.0 (2026-06-29)

### Added

- Runtime model-data refresh: `refreshModels()` pulls updated model data from a default URL, a URL you control, or a local `file://` path. Then you can use `registerModelData()` to register it once, or provide a `config.modelData` per call.
- Hosted-tools catalog: `getHostedTools()` and `hostedToolPricingFor()` expose which server-side tools each provider offers (web search, code execution, file search, image generation, etc) plus structured pricing.
- Hosted web search: enable per call with `hostedTools: ["web_search"]` on Anthropic, Google, and OpenAI Responses models. Results come back normalized in `PromptResult.hostedToolResults`, with an estimated cost folded into `CostEstimate`.
- `registerEmbeddingProvider()` and `registerImageProvider()` to register custom providers for `embed()` and `image()`, just like `registerProvider()` for text.
- New optional metadata fields for models: knowledge cutoff, release/updated dates, modalities, family, capability flags, and tiered/audio pricing.

### Changed

- Refreshed the baked-in model registry from models.dev. Corrected pricing and context limits, added models including `claude-opus-4-5`, `claude-sonnet-4-5`, `claude-haiku-4-5`, and `gpt-5-pro`.

## smoltalk 0.4.2 (2026-06-24)

### Added

- Exposed HTTP status, an allowlisted subset of response headers, the provider request id, and a parsed `retryAfterMs` on `SmolError`, plus new `SmolRateLimitError`, `SmolOverloadedError`, and `SmolAuthError` subclasses so retry code can `instanceof`-dispatch instead of sniffing status numbers.

### Security

- The raw provider error on `SmolError.cause` is now non-enumerable, with `toJSON` and `util.inspect` overrides — `JSON.stringify(err)`, structured loggers, and `console.error(err)` no longer leak `set-cookie` / `authorization` / `x-api-key` from upstream responses.
- Message `fromJSON` parse failures no longer dump the full payload (prompts, tool arguments, tool results) to `console.error` unconditionally; the raw JSON now prints only at debug log level.

## smoltalk 0.4.1 (2026-06-20)

### Changed

- Anthropic models default to adaptive `thinking` budgets.
- OpenAI models that only support the Responses API are now routed through it automatically.

## smoltalk 0.4.0 (2026-06-03)

### Added

- Anthropic prompt-caching support, with corrected cost estimation that no longer double-counts cached input tokens.

### Changed

- Refreshed the model registry.

## smoltalk 0.3.0 (2026-05-13)

- Added `image()` function for image generation.
- Added `embed()` function for embeddings.
- Updated model registry.
- Reverted experimental structured output retry/parsing and stricter structured output types from 0.2.1.
- CI: handle code-fenced JSON in live tests; updated Gemini image model name.

## smoltalk 0.2.0 (2026-05-08)

**Breaking:** `node-llama-cpp` is no longer a dependency of `smoltalk`. Local-model users must install [`smoltalk-llama-cpp`](./packages/smoltalk-llama-cpp/) and register it manually.

`egonlog` is also no longer an external dependency — it's been inlined into `lib/util/logger.ts`. The `EgonLog` class, `LogLevel` type, and `getLogger()` function are now exported from `smoltalk` directly. `EgonLogConfig` is internal and not exported.

### Migration

Before:

```ts
import { text } from "smoltalk";

await text({
  model: "model.gguf",
  provider: "llama-cpp",
  llamaCppModelDir: "./models",
  messages: [...],
});
```

After:

```ts
import { registerProvider, text } from "smoltalk";
import { LlamaCPP } from "smoltalk-llama-cpp";

registerProvider("llama-cpp", LlamaCPP);

await text({
  model: "model.gguf",
  provider: "llama-cpp",
  metadata: { llamaCppModelDir: "./models" },
  messages: [...],
});
```

Changes:

- `llamaCppModelDir` moves from a top-level field on the config to `metadata.llamaCppModelDir`
- `LlamaCPP` is no longer exported from `smoltalk`; import it from `smoltalk-llama-cpp` instead
- The `pnpm pull` script (which used `node-llama-cpp pull`) is gone — install `smoltalk-llama-cpp` if you need it
- If you imported `EgonLog` or `LogLevel` directly from `egonlog`, import them from `smoltalk` instead
- `EgonLog` no longer has `startTimer()`, `endTimer()`, or `time()` methods — those were unused in smoltalk and have been removed
- `getLogger(level)` now applies the level on every call, not just the first one. Previously, calling `getLogger("error")` after `getLogger("debug")` was silently ignored

## smoltalk-llama-cpp 0.1.0 (2026-05-08)

Initial release. Extracted from `smoltalk` core.

## smoltalk 0.1.0 (2026-05-08)

**Breaking:** removed several features that had accumulated and made the package complex without serving the core "wrapper around LLM provider APIs" purpose.

Changes:

- Removed the `lib/strategies/` directory — `model: { type: "race", ... }`, `model: fallback(...)`, etc. no longer work. Pass a `ModelName` string for `model`. Implement fallback or race logic in your own code if needed.
- Removed `lib/middleware.ts` and the `middleware` field on `SmolConfig`. Implement LLM-based pre/parallel validation externally.
- Removed `lib/latencyTracker.ts` and its `latencyTracker` export. The library no longer instruments per-call latency.
- Removed the `onStrategyStart` lifecycle hook (orphaned with strategies gone).
- Unified `SmolConfig` and `PromptConfig` into a single `SmolConfig` type. `SmolPromptConfig`, `ResolvedSmolConfig`, `BaseClientConfig`, `PromptConfig`, and `ModelParam` are no longer exported.
- Added `SmolClientConfig = Omit<SmolConfig, "messages"> & { messages?: Message[] }` for `getClient()`, so constructing a client doesn't require dummy messages.
- Simplified the `Model` class — `getResolvedModel()` is gone (use `getModel()`).
- Collapsed `BaseClient.text()` overloads from four to two.

If you were using strategies, middleware, latency tracking, or any of the removed types, the recommended migration is to drop the abstraction and call providers directly through `text()`/`textSync()`/`textStream()`.

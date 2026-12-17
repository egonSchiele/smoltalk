# AGENTS.md

## Project Overview

Smoltalk is a TypeScript npm package providing a unified interface across multiple LLM providers (OpenAI, Google Gemini, Anthropic, Ollama). It prevents vendor lock-in by letting users switch providers with minimal code changes.

## Quick Reference

```bash
pnpm install      # Install all workspace deps
pnpm --filter smoltalk build   # Required first on a clean checkout — see below
pnpm build        # Build all workspace packages
pnpm test         # Run vitest across packages
pnpm typecheck    # tsc --noEmit across packages

# Make shortcuts (recurse into each package)
make              # Build all packages (alias for `make all`)
make test         # Run tests in all packages
make publish      # Build then `pnpm publish` in each package
```

`pnpm test` and `pnpm typecheck` need `packages/smoltalk/dist/` to exist: the
plugin packages and the site all resolve smoltalk's types through it, and
`dist` is gitignored. Build smoltalk once after cloning. Do **not** add
`pretest`/`pretypecheck` hooks to the dependent packages to automate this —
smoltalk's build starts with `rm -rf dist`, and under a parallel `pnpm -r`
that races with smoltalk-llama-cpp's loader test importing `dist/index.js`.
CI builds smoltalk explicitly first for this reason.

This repo is a pnpm workspace monorepo:

- `packages/smoltalk/` — core library (cloud providers: OpenAI, Anthropic, Google, Ollama)
- `packages/smoltalk-llama-cpp/` — `node-llama-cpp` plugin for local models
- `packages/smoltalk-webllm/` — `@mlc-ai/web-llm` plugin for browser/WebGPU inference
- `site/` — static Vite/React site listing the model registry (deployed to Vercel).
  It imports the catalog from the `smoltalk/models` entry point; see `site/README.md`.

## Project Structure (within `packages/smoltalk/`)

```
lib/
├── clients/           # Provider implementations
│   ├── baseClient.ts  # Abstract base with shared logic (retries, tool loop detection)
│   ├── openai.ts      # OpenAI Chat Completions API
│   ├── openaiResponses.ts  # OpenAI Responses API
│   ├── google.ts      # Google Gemini via @google/genai
│   └── ollama.ts      # Ollama (local or cloud)
├── classes/
│   ├── ToolCall.ts    # Tool call representation
│   └── message/       # Polymorphic message classes (User, Assistant, System, Developer, Tool)
├── types.ts           # Core types (SmolConfig, PromptResult, StreamChunk)
├── models.ts          # Model registry with pricing/token limits
├── functions.ts       # Public wrapper functions (text, textSync, textStream)
├── client.ts          # getClient() factory + registerProvider() for plugins
├── types/result.ts    # Result<T> = Success<T> | Failure discriminated union
├── util/tool.ts       # Zod-to-provider schema conversion
├── util/logger.ts     # Logging (EgonLog class, inlined — no external dep)
├── smolError.ts       # Custom error class
└── util.ts            # Small utilities (rounding)
```

## Architecture

- **SmolClient interface** (`types.ts`): Contract all providers implement — `text()`, `textSync()`, `textStream()`
- **BaseClient** (`baseClient.ts`): Abstract class with shared behavior — response format validation/retries, tool loop detection, stream/sync dispatching
- **Provider clients**: Each extends BaseClient, overrides `_textSync()` and `_textStream()`
- **Message classes**: Each message type (UserMessage, AssistantMessage, etc.) has `toOpenAIMessage()`, `toOpenAIResponseInputItem()`, `toGoogleMessage()`, `toOllamaMessage()` — format conversion is encapsulated in the message, not the client
- **Tool/schema conversion**: Zod schemas are the single source of truth; `lib/util/tool.ts` converts them to each provider's format

## Key Patterns

- **Result type**: Operations return `Result<T>` (success/failure union) instead of throwing
- **Streaming**: All providers yield `AsyncGenerator<StreamChunk>` with chunk types: `text`, `commentary` (progress notes, OpenAI Responses only), `thinking`, `tool_call`, `done`, `error`
- **Cost tracking**: Every response includes token usage and cost estimates from `models.ts` pricing data
- **ES Modules**: Package uses `"type": "module"` — all internal imports use `.js` extensions
- **Strict TypeScript**: `strict: true`, target ESNext, module nodenext

## Thought Signatures / Extended Thinking

Two providers support returning encrypted reasoning state alongside responses:

- **Anthropic** (`claude-opus-4-5`, `claude-sonnet-*`, etc.): Enable via `thinking: { enabled: true, budgetTokens: 5000 }` in `SmolConfig`. Returns `ThinkingBlock[]` in `PromptResult.thinkingBlocks`. Each block has `text` (the visible reasoning) and `signature` (encrypted verification token).
- **Google Gemini** (Gemini 3+ models): Thought signatures are returned automatically on thinking models. Parts with `thought: true` are captured into `PromptResult.thinkingBlocks`.
- **OpenAI**: No equivalent — o1/o3 reasoning is fully hidden.

**Round-tripping**: `AssistantMessage` stores `thinkingBlocks` and passes them back per provider:
- `toAnthropicMessage()` prepends `{ type: "thinking", thinking, signature }` blocks (required by Anthropic during tool use)
- `toGoogleMessage()` prepends `{ thought: true, text, thoughtSignature }` parts (required by Gemini 3+ during tool use)

**Usage**:
```typescript
const result = await textSync("Solve this step by step", {
  model: "claude-opus-4-5",
  thinking: { enabled: true, budgetTokens: 8000 },
});
// result.thinkingBlocks → [{ text: "Let me think...", signature: "WaUj..." }]
```

### Reasoning summaries

`reasoningSummary: true` on `SmolConfig` asks the provider for a summary of
the model's reasoning. A caller can show it as a status line, because it
arrives in the same reply as the tool calls. Each client asks in its own
way:

| Provider | What the request gets |
|---|---|
| `openai-responses` | `reasoning: { effort, summary: "auto" }`, keeping any effort |
| `anthropic` | `display: "summarized"` on the thinking param |
| `google` | `includeThoughts: true` on `thinkingConfig` |
| `openai` (Chat Completions) and the rest | Nothing. Chat Completions cannot return reasoning text. |

The rules:

- **It never turns thinking on.** On Anthropic, `display` is added when
  `thinking` or `reasoningEffort` already turned thinking on. A model the
  registry marks `canDisable: false`, such as Opus 5.5, thinks on every
  request, so it gets `{ type: "adaptive", display: "summarized" }` from the
  option alone.
- **It applies only to a model the registry marks as reasoning**, on
  `openai-responses` and `google`. OpenAI refuses `reasoning` settings on a
  model that does not reason. `BaseClient.isReasoningModel` makes the check.
  It reads only the registry, so `replayReasoning: false` does not turn
  summaries off. A client built with no provider never gets a summary.
- **Anthropic's newer models need it.** Opus 4.7 and every later model
  default to `display: "omitted"`, which returns thinking blocks with empty
  text. Opus 4.6, Sonnet 4.6, and older models default to `"summarized"`,
  and accept the field anyway. Live tests in `anthropic.live.test.ts` check
  this on Haiku 4.5, Sonnet 4.6, Opus 4.7, and Opus 5.5.
- **`PromptResult.reasoning` holds the text for every provider**, whether or
  not the option is set. `finishResult` in `BaseClient` fills it from the
  thinking blocks when the provider did not set it, on both the sync and the
  stream path.
- **`rawAttributes` still wins.** `rawAttributes: { reasoning: … }` replaces
  the whole `reasoning` object, effort included.
- **A summary is not guaranteed.** OpenAI sometimes sends an empty one, more
  often when the model thinks only briefly. OpenAI may also refuse the
  request from an organization it has not verified. The option is off by
  default for that reason.

## Logprobs

`logprobs: { top? }` on `SmolConfig` asks for each generated token's log
probability. Only OpenAI honours it: Chat Completions
(`logprobs`/`top_logprobs`) and Responses
(`include: ["message.output_text.logprobs"]`/`top_logprobs`). Every other
provider ignores it and returns no field. The result is
`PromptResult.logprobs`, an array of `TokenLogprob` (`{ token, logprob,
top? }`). Every translation from a wire shape lives in
`lib/clients/logprobs.ts`; a client only collects raw pieces and calls in.
The streaming path accumulates per-chunk pieces (OpenAI chat sends deltas;
the Responses `response.output_text.done` event carries the whole part) and
puts the array on the `done` result. `AssistantMessage.logprobs` carries it
and `toJSON` and `AssistantMessageJSONSchema` both know it, so it survives a
checkpoint.

Google is deliberately left out: the Gemini Developer API rejects logprobs
outright (checked 2026-09-26, `@google/genai` 2.10.0, API-key path).
Non-streamed with `responseLogprobs` returns `400 Logprobs is not enabled
for this model` (`... for models/<name>` on 2.5 models), and streaming
returns `400 LogProbs is not supported in streaming mode` before the
per-model gate, so every model refuses it. `SmolGoogle.buildRequest`
therefore never sends the parameter (a guard test pins this). Logprobs may
exist on Vertex AI, which smoltalk's Google client does not speak.

## Decision models

`decide(state, questions, config)` in `lib/decide.ts` asks a decision model
(TypeSafe's Jev, or a Laya server) typed `noul`/`choice`/`score` questions and
returns answers with probabilities. It follows the `embed()` shape: payload
first, config last, provider/key/base URL through `lib/util/provider.ts`. The
providers are `typesafe` and `openrouter`; a Laya server is reached with
`baseUrl.typesafe`. OpenRouter uses `apiKey.openRouter` or `OPENROUTER_API_KEY`
and appends `/systemone` to its normal `/api/v1` base URL. TypeSafe and Laya
append `/v1/systemone` to their base URL. Cost is priced by the requested model's
registry entry (`decisionModels` in `lib/models.ts`), so an unknown model has
no cost. `PromptResult.rawData` exists so a caller can carry the full answers
onto an assistant message.

## Files API

`uploadFile(source, { provider })` uploads a file to a provider's Files API and
returns a `ProviderFileRef` usable directly as an attachment (`filePart(ref)` /
`imagePart(ref)`). `deleteFile(ref)` removes it. `registerFileProvider(name, impl)`
adds a custom provider. Built-ins: openai, anthropic, google (others → Failure).
OpenAI image-by-file_id requires the `openai-responses` provider.

**Lifecycle (caller-owned):** uploaded files persist until you call `deleteFile`
— OpenAI keeps them indefinitely (storage bills accrue), Anthropic applies a
retention window (a cached ref can 404 later), Google auto-expires ~48 h
(surfaced as `ProviderFileRef.expiresAt`). No list/GC helper in v1.

**When to use it:** prefer `uploadFile` for files more than a few MB — it sends
bytes directly, avoiding the ~1.3× base64 round-trip that inline attachments
(bytes → base64 → provider) pay. Default size cap 100 MB (`opts.maxBytes`).

**Security:** `{ kind: "path" }` reads any process-readable file and
`{ kind: "url" }` fetches arbitrary http(s) URLs — do not pass untrusted paths
or URLs. See `lib/files.ts` and `docs/superpowers/specs/2026-06-30-files-api-design.md`.

## ChatGPT subscriptions (`openai-subscription`)

`SmolOpenAiSubscription` (`lib/clients/openaiSubscription.ts`) is the
Responses client paid from a user's ChatGPT plan. It is a provider, not an
option: nothing outside the subclass asks "is this a subscription?". It
takes the token from `apiKey.openAiSubscription` or
`OPENAI_SUBSCRIPTION_TOKEN` and never from `OPENAI_API_KEY`, pins
`https://api.openai.com/v1` with no organization, project or admin key,
removes `OPENAI_SUBSCRIPTION_REFUSED_FIELDS` with one warning per field per
process, sets `store: false`, always streams, reports no cost, offers hosted
web search through its own catalog entry, and raises `SmolQuotaError` for
`subscription_sharing_usage_limit_exceeded`. On every Responses client,
`response.failed` and a stream with no terminal event raise an error, the
stream path reports hosted tool results, and `SmolError` keeps OpenAI's
`code` and `param`. See CLAUDE.md for why.

## Custom Models & Pricing

Cost tracking reads pricing from the model registry in `lib/models.ts`.
`Model.calculateCost()` (`lib/model.ts`) computes cost from the merged registry
entry; an unknown model (or one with no `*TokenCost` fields) returns `null`, and
`PromptResult.cost` is then omitted — no error.

Three ways to supply pricing for a model not in the baked-in catalog, all public:

- **`registerTextModel({...})`** — append one text model at startup. Needs
  `modelName`, `provider`, `maxInputTokens`, `maxOutputTokens` (type required)
  plus the `*TokenCost` fields you want tracked.
- **`registerModelData(blob)`** — register a full `ModelDataBlob` globally (same
  blob shape `refreshModels()` returns).
- **`config.modelData`** — layer a blob over the baseline for a single call.

Precedence: per-call `config.modelData` > `registerModelData` (global) > baked-in
baseline, deep-merged field-by-field. **The merge key is `provider:modelName`**,
so the registered `provider` must match the `provider` used at call time or the
lookup misses and cost is silently dropped. See the "Custom models & pricing"
section in `packages/smoltalk/README.md` for examples, and `mergeModelData` /
`getModel` in `lib/models.ts` + `lib/modelData.ts`.

## Adding a New Provider

There are two paths: **in-tree** (built into smoltalk core, like OpenAI/Anthropic/Google/Ollama) or **external plugin** (a separate package, like `smoltalk-llama-cpp`).

### In-tree (built-in providers only)

1. Create `lib/clients/newprovider.ts` extending `BaseClient`
2. Implement `_textSync()` and `_textStream()`
3. Add conversion methods to each message class in `lib/classes/message/`
4. Add conversion function in `lib/util/tool.ts` if tool format differs
5. Add provider to `getClient()` switch in `lib/client.ts`
6. Add models to the registry in `lib/models.ts`

### External plugin

1. Create a new package that depends on `smoltalk` as a peer dependency
2. Implement a class that extends `BaseClient` (imported from `smoltalk`)
3. Export the class from your package
4. Users register it at runtime: `registerProvider("your-provider-name", YourClient)` before calling `text()`/etc.

Plugins read provider-specific config via `config.metadata` rather than top-level `SmolConfig` fields. See `packages/smoltalk-llama-cpp/` for a worked example.

## Dependencies

- **Package manager**: pnpm

## Testing
Put test files alongside implementation with `.test.ts` suffix. Use `vitest` for testing.

```bash
pnpm test
```
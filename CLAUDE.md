# CLAUDE.md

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

## Reasoning sent back to the model

Providers return a model's reasoning in two shapes, and smoltalk keeps both on
the assistant message so the next request can send them back.

1. **Signed thinking.** Anthropic returns thinking blocks with a `signature`
   (enable with `thinking: { enabled: true, budgetTokens: 5000 }`). Gemini 3
   returns parts with `thought: true` and a `thoughtSignature`. Both become
   `ThinkingBlock[]` on `PromptResult.thinkingBlocks` and on the
   `AssistantMessage`. Each block records the provider that made it,
   as the name the client was resolved under (`"anthropic"` or `"google"`,
   unless it was registered under another name). Both providers require the
   blocks back during tool use. A Gemini message whose first function call
   has no signature (smoltalk's parsed reply had none, or another provider
   made the call) goes back with Google's placeholder,
   `skip_thought_signature_validator`, on that call, in every turn of the
   history, because Gemini refuses it otherwise. The placeholder is never
   stored.
2. **Reasoning records.** Every other reasoning becomes one
   `ReasoningRecord` on `PromptResult.reasoningRecord` and on the message's
   `reasoning`. It records the provider (the name `getClient` resolved) and
   the model, and how it goes back. `PromptResult.reasoning` holds the text
   for logs.

A record goes back in the field it came in:

| Where it came from | `format` | What goes back |
|---|---|---|
| OpenRouter `reasoning_details` | `reasoning` | `reasoning_details`, unchanged |
| OpenRouter `reasoning` with no details | `reasoning` | `reasoning: text` |
| A compatible server's `reasoning_content` (vLLM, DeepSeek, Kimi) | `reasoning_content` | `reasoning_content: text` |
| Responses API `reasoning` output items | `responsesItems` | each item, just before the item it led to |
| Responses API replies that searched the web | `responsesOutput` | the reply's whole `output`, without ids |
| Anthropic replies with thinking mixed with hosted tool blocks, or redacted thinking | `anthropicContent` | the reply's content list, unchanged (tool_use blocks the message no longer has are dropped) |

The record keeps the text only when no details or items came, so the
reasoning is stored once. OpenRouter streams `reasoning_details` in pieces
that share an `index`; `mergeReasoningDetails` joins them into one entry per
index and type, so a signature stays with the text it signs, and a summary
and an encrypted entry at the same index stay apart.

**Anthropic replies the rebuild gets wrong.** An Anthropic reply goes back
rebuilt from its thinking blocks, text and tool calls, in that order. The API
refuses that for a reply with thinking around a hosted web search (or with
redacted thinking): the latest assistant message's thinking must come back
as it went out. Such a reply keeps its whole content list in an
`anthropicContent` record (`lib/util/anthropicReplay.ts`), next to its
`thinkingBlocks`, which logs still read. Unlike other records, it matches
by provider only and still goes back with `replayReasoning: false`, as
thinking blocks do. It goes back for every message that has it, not only
the latest: the API refuses the rebuilt form of an older one too, and it
takes the hosted blocks in a request that has no web search tool (both
checked 2026-12-02). The list holds each search result's
`encrypted_content`, so a reply with several searches can add tens of KB to
a saved message, and those tokens are sent again on every later turn. A client with no provider makes no record. A message whose
text was changed, or that has a tool call the reply did not make, is rebuilt.
Claude can start a search in the same breath as a tool call, and that search
never gets a result. It is left out, because the API refuses it once the turn
has moved on.

**The rule.** A client builds a `ReplayTarget` (the provider and model it
was built for, which are what the request is sent to, and whether records
are on) in `BaseClient.replayTarget()` and passes
it to each message's conversion method. A record goes back only when its
provider and model both match the target. Thinking blocks match by provider
only, because Anthropic asks for blocks to be passed back after a model
switch and drops the ones the new model cannot read. A block with no
provider was saved before blocks recorded one, and it is always sent. A
message converted with no target behaves as before.

**Never as text.** Reasoning from another model is dropped, not turned into
visible text. In the Pi coding agent, Kimi began writing its own thinking
into its replies after it was sent GLM's reasoning as text.

**Turning it off.** `replayReasoning: false` on `SmolConfig` stops records
from going back. It never removes Anthropic or Google thinking blocks,
because those providers require them during tool use.

**The Responses API.** smoltalk resends the whole conversation on every call
and never sets `previous_response_id`, so OpenAI keeps no reasoning between
calls. For a model the registry marks as a reasoning model (looked up under
the client's provider, in the call's `modelData` first), the request adds
`"reasoning.encrypted_content"` to `include` (merged with the logprobs
entry), and the encrypted items come back on the reply. Each item records
the `call_id` of the function call directly after it, or `"message"`, and
goes back just before that item. An item with no `encrypted_content` is not
kept, because an item sent back by id alone fails when the conversation is
not stored. An item followed by anything else is not kept either. Nor is an
item that led to a progress note, when the reply also has an answer: a
record can name only the message that `output` became. The notes themselves go back, if the caller gives the assistant
message the result's `commentary` and `phase`. An item whose function call is
gone from the message is dropped, because the API refuses a reasoning item
sent on its own.
A reasoning model missing from the registry, or whose entry has no
`reasoning` field, never asks for the encrypted items, so its reasoning
never goes back and nothing reports it. Add the model to the registry, or
pass it in `modelData`, to turn replay on for it. `store` is left at
OpenAI's default. Two live tests in
`openai-responses.live.test.ts` check that the items are accepted before a
function call and before a text reply.

**A Responses reply that searched the web.** OpenAI runs a hosted search
inside the reply, and a message has no field for it. Rebuilt without it, the
model reads "I'll check the docs" with no sign that it did, and searches
again: one agent cited a new search in 13 replies in a row. So a reply with a
`web_search_call` keeps its whole `output` in a `responsesOutput` record
(`lib/util/responsesReplay.ts`), and the next request gets every item in its
order: notes, searches, reasoning, citations and calls.

- It matches by provider only, as `anthropicContent` does, because a search
  is not tied to the model that made it. Its reasoning still goes only to the
  model that wrote it, and not with `replayReasoning: false`.
- Every item goes back without its `id`. OpenAI ties ids together, and
  refuses a message sent with its id but without the reasoning before it.
  Without ids every form was accepted, with `store` on and off, and with the
  search tool not offered (checked 2026-12-17).
- A tool call the message no longer has is left out, with the reasoning that
  led to it. Text a caller changed takes the place of the reply's text.
- The progress notes follow the message's `commentary`: a note the caller
  removed is left out, and a changed one is sent as changed. A message with
  no `commentary` sends no notes.
- A search holds the query, not the page. What the model read is in the
  encrypted reasoning after it, so another model learns only that the search
  was made.

Not covered: Ollama and llama-cpp, whose clients do not extend `SmolOpenAi`,
and DeepSeek's rule that every earlier assistant message carry a
`reasoning_content`.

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
  the whole `reasoning` object, effort included. It is the one field smoltalk
  builds that a raw attribute may replace.
- **A summary is not guaranteed.** OpenAI sometimes sends an empty one, more
  often when the model thinks only briefly: 2 of 8 tries for the same
  request in the live test, and every try for `gpt-5-mini` on a one-line
  riddle. OpenAI may also refuse the request from an organization it has not
  verified. The option is off by default for that reason.

## What goes in a request

**System messages on the Responses API** go in `input` as `developer` messages,
in their place. The ones that open a chat then start every request the same
way, which is what OpenAI caches. GPT-6.2 and later read `instructions` after
`input`, and never cache them (`instructionsAfterInput` in the registry), so
for those models a system message pushed partway through the chat goes in
`instructions`: removing it on a later turn then leaves the earlier turns
cached. Measured 2026-12-18 over five turns with one system message that
changed every turn, as the share of input read from cache on turns 2 to 5:

| Layout | gpt-6.2-sol | gpt-5.6-sol |
|---|---|---|
| Everything in `instructions` (before) | 0% | 0% |
| Opening in `input`, later in `instructions` | 74% | 0% |
| All in `input`, in place | 72%, and the history is never cached | 70% |

Set `instructionsAfterInput` on every new model from GPT-6.2 on.

**`rawAttributes`** is for fields smoltalk has no option for. Each client names
the fields it builds in `ownedRequestKeys()`, and a raw attribute with one of
those names is left out with a warning. Where one field holds both
(Gemini's `config`, Ollama's `options`, the Responses API's `text` and
`include`), the caller's part is merged under the client's. `temperature` and
`tool_choice` pass: Agency and the MLX client set them this way.

**`reasoningEffort`** is turned into a level the model has once, in
`BaseClient.normalizeEffort`, from the registry's `levels`. A model with none
listed gets `low`, `medium` or `high`, so clients and older plugins never see a
level they do not know. `none` stays `none` only for a model the registry says
can stop (`canDisable`), and each client turns reasoning off its own way.

**`toolChoice`** is checked in `BaseClient` before anything is sent: a forced
choice fails for a tool the call does not have, and for a model the registry
marks `forcedToolUse: false` (Opus 5.5 and 5.6, Sonnet 5.5 and 5.6, Fable 5.1 and 5.2). The
Anthropic client adds its own case in `toolChoiceProblem`: a model that
thinks on a budget (Haiku 4.5 and older) refuses a forced call while thinking
is on. Loop
detection drops a forced choice, which would keep the loop going. The second
half of a tools-plus-schema call never forces a tool. `lib/util/toolChoice.ts`
holds each provider's form.

**`timeoutMs`** is one deadline for the whole call, kept in `BaseClient`
(`lib/util/deadline.ts`) rather than in the SDKs, because an SDK's own time
limit covers one attempt and stops at the response headers of a stream. It
throws `SmolTimeoutError`, where a caller's abort is reported as an abort.

**`headers`** go on every request, and can never replace the credential
(`callerHeaders`).

## Errors, refusals and usage

- **Errors.** Every client sorts a provider's error with
  `providerError(message, options)` in `lib/util/providerError.ts`: by the
  provider's code, then by what the status settles, then by the message. A 429
  is never a prompt that is too long, because Gemini's message for a
  per-minute limit names a token count. A client adds only what is its own,
  such as the ChatGPT plan's codes (`PLAN_ERRORS`).
- **Refusals** are replies, not errors: the model's words are the `output`, and
  `stopReason` is `"content_filter"`, on every provider that has them.
  `textWithRetry` returns such a reply unchecked even in strict mode, since
  asking again for JSON does not change the answer, so a strict caller must
  check `stopReason` before reading `output` as its schema. Only a reply with
  text counts: a filter that left none (Gemini's `RECITATION`) fails a strict
  call as any empty reply does. A prompt Google blocks has no reply, so it
  throws `SmolContentPolicyError`.
- **Usage** covers every request a call made, strict retries included
  (`combinedSpend`). `reasoningTokens` is part of `outputTokens`, not added to
  it. OpenAI's cache writes are `cacheCreationInputTokens`, billed above the
  input rate from GPT-5.6 on.
- **Anthropic's `max_tokens`.** The SDK refuses to send a request over about
  21,000 unstreamed, so a sync call over that is read as a stream
  (`resultOfStream`, which the ChatGPT plan uses for every call). A thinking
  budget is lowered to fit a cap the caller set, and the cap is never raised.

## Reading a stream

Every client that talks to a server reads its provider's stream through
`BaseClient.readStream`, and says which event finishes a reply. (The WebLLM
and llama.cpp plugins run the model in the process and have no connection to
lose.) The reader holds the rules for all of them,
so a fix cannot reach only one client:

- A provider error partway through is thrown as a `SmolError`, mapped by the
  client's `rethrowAsSmolError`.
- An abort is thrown as an abort. The OpenAI and Anthropic SDKs end their
  streams quietly when the signal fires. `textStream` turns it into a
  `timeout` chunk and `textSync` into the failure "Request was aborted".
- A connection that breaks partway makes the transport throw (`terminated`).
  The message is kept. Anthropic's SDK replaces it with "Connection error.",
  so its client says `isLostConnection` and the reader throws
  `STREAM_ENDED_EARLY` instead.
- A stream that ends with no finish event throws `STREAM_ENDED_EARLY`, whose
  "stream ended" lets Agency retry it as a dropped connection.
  `openai-compat` returns false from `alwaysSendsFinish()`, because an
  arbitrary server may never send a finish reason; it logs a warning instead.

`lib/clients/conformance.test.ts` runs the same cases against every wire
format, with the fake replies in `wireFakes.ts`. Put a new rule about reading
replies there, not in one client's tests.

**Tool arguments that are not a JSON object** (a call cut off partway) leave
`ToolCall.arguments` as `{}` and put the text in `ToolCall.invalidArguments`.
A caller must not run such a call. Blank text, or `null`, is a call with no arguments.
Copy a call with `withArguments`, which keeps everything else it carries.

## Tools plus a response format

Google rejects a request with both function calling and a JSON schema, and a
local server (`mlx`, `llama-cpp`) accepts one but leaves the schema
unenforced. All three clients make such a call as two requests: the tool
round, then the reply in the schema. They share
`lib/clients/structuredAfterTools.ts`, which keeps the whole conversation in
the second request, and the first request's web searches on the result. Each
client passes a `formatConfig` saying how its backend is made to enforce the
schema (`tool_choice: "none"` for `mlx`, no tools for the others).
`responseFormatOptions.separateFromTools: false` turns it off for the local
clients; Google always splits. Streaming is never split.

`textWithRetry` calls `_textSync` again when a strict reply fails validation.
The shared helper must not run the tool round on that call: the model could
answer the request to fix its JSON with a tool call, and the caller would run
a tool a second time. It recognises the retry by the last message, which
`lib/clients/validationRetry.ts` both builds and tests for, and then makes
only the format request. Keep the retry messages in that file so the two
cannot drift apart.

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
(TypeSafe's Jev, other vendors' models through OpenRouter, or a Laya server)
typed `noul`/`choice`/`score` questions and returns answers with
probabilities. It follows the `embed()` shape: payload first, config last,
provider/key/base URL through `lib/util/provider.ts`.

`decide()` picks a provider function (`DecideProvider`): a built-in one from
`builtInProvider`, otherwise one added with `registerDecisionProvider` (a
null-prototype registry, as in `embed.ts`; built-in names win). It keeps the
work every provider needs: `checkQuestions` before the call, `checkAnswers`
and the cost after it. A provider only sends the request and returns a
`DecideProviderReply`. The System One wire format lives in
`lib/decide/systemone.ts`: each built-in server that speaks it is a row of
`SYSTEMONE_SERVERS` (path plus missing-key message; look rows up with
`Object.hasOwn`), and all share `systemoneDecide`. A row with no
`missingKeyMessage` is a server that takes no key. Today the rows are
`typesafe`, `openrouter`, and `laya` (Laya's own server: no key,
`baseUrl.laya` / `LAYA_BASE_URL` / `http://127.0.0.1:8000`). Reaching a Laya
server through `typesafe` with `baseUrl.typesafe` still works.
OpenRouter uses `apiKey.openRouter` or `OPENROUTER_API_KEY` and appends
`/systemone` to its normal `/api/v1` base URL. TypeSafe and Laya append
`/v1/systemone` to their base URL.

The one built-in with its own wire format is `openai` (`gpt-6-luna`, OpenAI's
Decisions API at `<baseUrl.openAi or https://api.openai.com/v1>/decisions`).
`lib/decide/openai.ts` translates both ways as pure functions
(`toOpenAiRequest`, `fromOpenAiReply`); a refusal of any question fails the
whole call. Built-ins with their own format sit in `OTHER_BUILT_INS` in
`decide.ts`, and the unknown-provider message lists both tables. Both wire
formats share `postDecisionRequest` and `shapeFailure` in
`lib/decide/http.ts`. `gpt-6-luna` is in the catalog twice under `openai`
(text and decision); `decide()` reads its entry with
`getDecisionModelForProvider`, which sees only decision entries.

`llama-cpp` is the other entry in `OTHER_BUILT_INS`: `llamaCppDecide` follows
`embed()`'s llama-cpp case (a hand registration under `llama-cpp` wins, the
one exception to built-ins winning; otherwise `loadLlamaCpp()` and the
plugin's optional `decide`). The plugin
(`packages/smoltalk-llama-cpp/lib/decide.ts`) runs a local `.gguf` through
node-llama-cpp's decision context (default 4,096-token context, one per file
in `nativeRegistry.ts`, never shared with chat). `createDecisionEntry` refuses
a dedicated decision GGUF (one with `{architecture}.decision.type` in its
metadata, such as Julia-1 or Laya): node-llama-cpp loads it but answers
uniformly.

Cost is priced by the requested model's registry entry (`decisionModels` in
`lib/models.ts`), so an unknown model has no cost. `PromptResult.rawData` exists so a caller can carry the full answers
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

**Filename:** `uploadFile` sends `opts.filename`, else the path's or URL's
last segment, else `upload`. When the name's extension does not stand for
the MIME type (`extensionMatchesMime` in `lib/util/mime.ts`), the MIME type's
extension is added: `upload.pdf`, and `2401.12345.pdf` for an arXiv link.
OpenAI accepts an upload whose extension it does not know, then refuses to
read it in a request ("Expected ... file type to be a supported format ...").

**Security:** `{ kind: "path" }` reads any process-readable file and
`{ kind: "url" }` fetches arbitrary http(s) URLs — do not pass untrusted paths
or URLs. See `lib/files.ts` and `docs/superpowers/specs/2026-06-30-files-api-design.md`.

## ChatGPT subscriptions (`openai-subscription`)

`SmolOpenAiSubscription` (`lib/clients/openaiSubscription.ts`) is the
Responses client paid from a user's ChatGPT plan. It is a provider, not an
option: a subscription differs from an API key only in things that already
vary by provider (the credential, the fields a request may carry, and the
cost). Keep it that way. Nothing outside the subclass asks "is this a
subscription?".

- **Credential.** `apiKey.openAiSubscription` or `OPENAI_SUBSCRIPTION_TOKEN`,
  an OAuth access token sent as the bearer. `resolveApiKey` never falls back
  to `OPENAI_API_KEY` for it: an API key paying for a subscription request
  is the failure that matters most. Sign-in and refresh are the caller's.
- **Address.** `clientOptions` pins `https://api.openai.com/v1` and sets
  `organization`, `project` and `adminAPIKey` to `null`. The SDK reads each
  from the environment otherwise, and an `OPENAI_ADMIN_KEY` would replace
  the token in the `Authorization` header.
- **Request.** `buildRequest` calls the parent's, then removes
  `OPENAI_SUBSCRIPTION_REFUSED_FIELDS` (OpenAI's preview limitations) and
  sets `store: false`. Removing after the parent also removes fields a
  caller passed in `rawAttributes`. The warning for each field is kept in a
  module-level list, because `text()` builds a new client for every call:
  per instance, a caller setting `maxTokens` would be warned on every call.
  `include` is not on OpenAI's list, so logprobs (without `top_logprobs`)
  and `reasoning.encrypted_content` still go out.
- **Web search.** The hosted-tool catalog matches providers exactly, so
  `openai-subscription` has its own `web_search` entry, priced `free` so no
  cost is estimated. The parent's stream path parses hosted tool results
  from the finished response, under the client's provider name, as the sync
  path does; the subscription's sync path is that stream path.
- **Streaming only.** The route refuses unstreamed requests, so `_textSync`
  reads `_textStream` and returns its `done` result.
- **No retries in the SDK** unless the caller sets `maxRetries`, as in OpenAI's
  sample: it would send a used-up plan's request three times.
- **No cost.** The plan or the user's ChatGPT credits pay, and no response
  says which, so `calculateUsageAndCost` keeps the token counts only. The
  provider is aliased to `openai-responses`, then `openai`, in
  `PROVIDER_FAMILY_ALIAS` for capabilities, so a model listed under either
  is found; the dropped cost is what stops it borrowing their prices.
- **Errors.** `subscription_sharing_usage_limit_exceeded` is a
  `SmolQuotaError`, like `insufficient_quota`. Callers must not retry it.

Some behaviours of the parent apply to every Responses user. The stream is
read as raw events, from `responses.create({ stream: true })`. Do not go back
to the SDK's `responses.stream()` helper: it throws on any event type it does
not know, and the ChatGPT plan's route sends one (`response.metadata`). The
loop skips the events it does not use. `response.failed` raises its error (the
SDK does not throw on it). A streamed reply reports hosted tool
results and their cost, as a sync one does. Every `SmolError` from OpenAI
keeps the provider's `code` and `param`.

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
baseline, deep-merged field-by-field. **The merge key is
`type:provider:modelName`**, so the registered `provider` (and `type`) must
match the entry used at call time or the lookup misses and cost is silently
dropped. The type is in the key because one provider can serve a text model
and a decision model under the same name (`gpt-6-luna`). An overlay entry with
no `type` takes the type of the first base entry with its provider and name.
See the "Custom models & pricing" section in `packages/smoltalk/README.md` for
examples, and `mergeModelData` / `getModel` in `lib/models.ts` +
`lib/modelData.ts`.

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
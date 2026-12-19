# Proactive fixes: four stacked smoltalk PRs, one release

Goal: fix the bugs and gaps found by reading smoltalk against other LLM
packages, so Agency and Perry don't find them one release at a time. All
four PRs merge before anything is published. Then one Agency PR and release,
then one Perry PR.

Every bug gets a failing test first. "The shared suite" is
`lib/clients/conformance.test.ts`, which runs the same cases against all five
wire formats, so a fix cannot reach only one client.

## PR 1: streams and tool calls

- **One stream reader in `BaseClient`.** Each client says which event
  finishes a reply. The reader maps errors, turns an abort into an abort, and
  throws "stream ended" when the finish never came. A blocked Gemini prompt
  counts as finished. `openai-compat` (arbitrary servers) opts out of the
  finish check and logs a warning.
- **`ToolCall.invalidArguments`** holds the raw text of arguments that are not
  a JSON object. Blank text is `{}` and valid. It survives save, load and
  `repairToolCalls`.
- **Parallel calls.** A Gemini chunk with `args` is a new call; one with none
  updates the earlier call. Ids are never made up from the tool's name.
  Ollama keeps every call and gets past calls with object arguments.
- **Tool schemas.** One function builds the parameters and keeps `$defs`.
  Ollama gets the OpenAI tool shape. A parameter named `strict` is no longer
  removed for Gemini.

## PR 2: usage, errors and retries

- **Usage.** OpenAI cache writes, replies that end `incomplete`, every strict
  retry, streamed Gemini searches, and a new `reasoningTokens`.
- **Strict retries.** The last reply is checked. `numRetries: 0` means none. A
  result with no `output` field uses up a retry.
- **Errors.** A Gemini 429 is a rate limit. Overflow and used-up credit are
  recognized for every client. A failed sync Responses call throws, as does a
  blocked Gemini prompt, sync and streamed. The ChatGPT plan does not retry
  inside the SDK, and knows the workplace limit code.
- **Refusals.** An OpenAI refusal is `output` with
  `stopReason: "content_filter"`, as Anthropic's already is. `textWithRetry`
  returns any `content_filter` reply as it is, so a strict caller gets the
  refusal's text and must check `stopReason`.
- **Anthropic.** A sync call too large for the SDK streams internally. The
  thinking budget is lowered to fit `max_tokens`; with no room for the 1,024
  minimum, thinking is left off with a warning. A failed search does not throw.
- **Gemini tools plus a schema** use `toolsThenStructuredOutput`, always. The
  helper keeps the first request's `hostedToolResults`, and the second request
  has no tools of either kind.

## PR 3: requests and caching

Measured 2026-12-18, five turns, three opening system messages and one that
changes every turn. Share of input tokens read from cache on turns 2 to 5:

| Layout | gpt-6.2-sol | gpt-5.6-sol |
|---|---|---|
| Before: everything in `instructions` | 0% | 0% |
| Opening messages in `input`, later ones in `instructions` | 74% | 0% |
| Every message in its place in `input` | 72%, opening only | 70% |

- **System prompt.** The opening run of system messages becomes `developer`
  messages. Later ones go to `instructions` for a model whose registry entry
  says `instructionsAfterInput` (GPT-6.2 and later), and stay in their place
  for any other.
- **`temperature`** on every client through `resolveTemperature`.
  `parallelToolCalls` on Chat Completions, only with tools. No empty `tools`
  or `tool_calls`.
- **`hooks` and `numSuggestions`** are removed. Nothing read them.
- **Safe `rawAttributes` (#73).** Each client declares `ownedRequestKeys()`.
  Gemini's `config` is merged under the client's. OpenAI's `text` and `include`
  are merged. `reasoning` still replaces the whole object, as documented.
- **Effort `xhigh` and `max`.** One `BaseClient` function maps a level to one
  the model lists. A model with no list gets at most `high`. GPT-6.2 models
  get their levels (probed live: low to max).
- **`headers`** on every client. They cannot replace the credential.

## PR 4: the remaining options

- **`toolChoice`**: `auto`, `none`, `required` or `{ tool }`. A registry field
  marks a model that refuses a forced tool; the call fails before it is sent.
  A forced tool that loop detection removed falls back to `auto`. The second
  half of a tools-plus-schema call never forces one. MLX uses it internally.
- **`isError`** on tool messages: Anthropic's `is_error`, Gemini's `error` key.
- **Live reasoning** on OpenAI and Anthropic.
- **`timeoutMs` and `maxRetries`.** Ollama's SDK has neither, so `timeoutMs`
  is an abort timer there and `maxRetries` is ignored.
- **Effort `none` and `minimal`**, through the same mapping.

## After the release

- **Agency:** retry "Connection error." (the OpenAI and Anthropic SDKs' word
  for a request that never connected) as a lost connection; today it is
  terminal. Pass the options through, refuse to run a call with
  `invalidArguments` and tell the model, set `isError`, widen
  `ReasoningEffort`, and allow `rawAttributes` in agent settings.
- **Perry and Agency's agent:** lift the 20,000-token Anthropic cap only
  together with the 10-minute call limit, since a long reply can pass it.

`CLAUDE.md` is updated in the PR that changes what it describes.

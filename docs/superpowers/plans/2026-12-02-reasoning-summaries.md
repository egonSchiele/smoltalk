# Reasoning Summaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `reasoningSummary: true` option to `SmolConfig` that asks each provider for a summary of the model's reasoning. The summary text always lands in `PromptResult.reasoning`, whichever provider returned it.

**Architecture:** Each client translates the option into its provider's own request field. A single helper in `BaseClient` fills `PromptResult.reasoning` from thinking blocks, for both the sync path and the stream path, so a caller reads one field for every provider.

**Tech Stack:** TypeScript, vitest, the OpenAI, Anthropic, and Google SDKs smoltalk already uses.

**Spec:** None. The design comes from a brainstorm in agency-lang on 2026-12-02. This section records it.

## Background

Agency's agent wants to show the user a one-line status of what the model is doing, without spending an extra model call on it. Many models think before they answer. Providers do not return the raw thinking, but several return a short summary of it if the request asks. The summary arrives in the same reply as the tool calls, so it costs no extra round. An OpenAI summary starts with a bold heading, such as `**Reading files for answers**`, which works as a status line.

We tried this in agency-lang on 2026-12-02 with no smoltalk change, by passing `rawAttributes: { reasoning: { effort: "high", summary: "auto" } }` to `gpt-5.5` through `openai-responses`. The summary came back in `PromptResult.reasoning`. The experiment found three problems that this plan fixes:

1. **`rawAttributes` replaces the effort.** smoltalk copies `rawAttributes` over the request it built, so `reasoning: { summary }` throws away the `reasoning: { effort }` that `reasoningEffort` set. The new option merges the two.
2. **The same `rawAttributes` crashes Chat Completions.** The `openai` provider sent `reasoning` as a top-level field, and OpenAI answered `400 Unknown parameter: 'reasoning'`. A caller that switches models cannot pass that attribute safely. The new option is ignored by providers that cannot return a summary.
3. **Each provider asks differently, and the text lands in different places.**

| Provider | How to ask | Where the text lands today |
|---|---|---|
| `openai-responses` | `reasoning.summary: "auto"` | `PromptResult.reasoning` (`addReasoning` in `openaiResponses.ts`) |
| `anthropic` | `thinking.display: "summarized"`, with thinking on. Opus 4.7 and the Claude 5 models default to `"omitted"`. | `PromptResult.thinkingBlocks` only |
| `google` | `thinkingConfig.includeThoughts: true` | `PromptResult.thinkingBlocks` only |
| `openai` (Chat Completions) | Not possible. The API returns no reasoning text. | Nothing |
| OpenRouter, compatible servers | Already returned with no request | `PromptResult.reasoning` |

## Decisions

- **The option is `reasoningSummary?: boolean` on `SmolConfig`, off by default.** A request without it is unchanged. OpenAI also offers `"concise"` and `"detailed"`. We leave them out until a caller needs one, and always send `"auto"`.
- **The option never turns thinking on.** It asks for a summary of thinking the model already does. On Anthropic, thinking stays off unless `thinking` or `reasoningEffort` turns it on, so the option adds nothing there. Turning thinking on costs tokens, and that is the caller's choice.
- **On `openai-responses` and `google`, the option applies only to a model the registry marks as reasoning.** OpenAI refuses `reasoning` settings on a model that does not reason, such as `gpt-4o`. A Gemini model that does not think, such as `gemini-2.0-flash`, should also get the request it gets today. One check serves both: `isReasoningModel(config)` on `BaseClient`, which looks the model up under the client's provider. It is the registry half of today's `asksForEncryptedReasoning`.
- **`isReasoningModel` checks only the registry.** It never reads `replayReasoning`. `replayReasoning: false` stops reasoning records from going back, and it must not stop summaries. `asksForEncryptedReasoning` keeps its own `replayRecords` check and calls `isReasoningModel` for the rest.
- **A client built with no provider never gets a summary.** `new SmolOpenAiResponses({ model })` has no provider to look the model up under, so `isReasoningModel` returns false. This is intended: `getClient` always sets a provider, and the encrypted-reasoning check already behaves this way.
- **Anthropic needs the option on newer models.** Opus 4.7 and the Claude 5 models default to `display: "omitted"`, which returns thinking blocks with empty text. Opus 4.6, Sonnet 4.6, and older models default to `"summarized"`. So sending `display: "summarized"` changes what newer models return, and is harmless on older ones. Source: Anthropic's [thinking docs](https://platform.claude.com/docs/build-with-claude/thinking).
- **`PromptResult.reasoning` is filled from thinking blocks for every provider, whether or not the option is set.** Today an Anthropic or Google caller has to read `thinkingBlocks` to get the text. After this change, `reasoning` holds the text for every provider. This is a visible change: a caller that logs `reasoning` will log Anthropic and Google thinking text it did not log before. The owner should confirm this decision when reviewing the plan.
- **`rawAttributes` still wins.** A caller who passes `rawAttributes: { reasoning: … }` replaces the whole `reasoning` object, as today. That is the existing rule for raw attributes, and this plan does not change it.
- **Chat Completions and every other provider ignore the option**, the same way they ignore `logprobs`.

## Global Constraints

- Never run prettier in this repo. Match the surrounding style by hand.
- Do not bump the version or edit `CHANGELOG.md`. The owner does both when publishing.
- On a fresh worktree, run `pnpm install` and then `pnpm --filter smoltalk build` before `pnpm test` or `pnpm typecheck`.
- Use types instead of interfaces, and objects instead of maps.

## Review Focus

1. **A non-reasoning model through `openai-responses`** (`gpt-4o`) with `reasoningSummary: true` must get the same request as without it. Otherwise OpenAI refuses the call. Task 1 pins this.
2. **`reasoningSummary` with `reasoningEffort`** on `openai-responses` must send both, as `reasoning: { effort, summary: "auto" }`. This is the bug the experiment found. Task 1 pins this.
3. **Anthropic with thinking off** and `reasoningSummary: true` must send no `thinking` field at all. Task 2 pins this.
4. **A reply with no reasoning** must leave `PromptResult.reasoning` absent, not set to `""`. Task 1 pins this for the helper, and pins that `textSync` and `textStream` both run every reply through it.
5. **An OpenAI organization that is not verified.** OpenAI may refuse a reasoning summary request from an organization it has not verified. The request then fails the way any other 400 does. No test can pin this without such an account. The CLAUDE.md section in Task 3 says so, which is why the option is off by default.

---

### Task 1: The option, OpenAI Responses, and `reasoning` from thinking blocks

**Files:**
- Modify: `packages/smoltalk/lib/types.ts` (the `SmolConfig` type, next to `reasoningEffort` and `replayReasoning`)
- Modify: `packages/smoltalk/lib/clients/openaiResponses.ts` (`buildRequest`, where it sets `request.reasoning`)
- Modify: `packages/smoltalk/lib/util/reasoning.ts`
- Modify: `packages/smoltalk/lib/clients/baseClient.ts` (`textSync`, where it calls `repairToolCalls`, `repairChunk`, and a new `isReasoningModel` next to `replayTarget`)
- Test: `packages/smoltalk/lib/clients/openaiResponses.reasoning.test.ts`
- Test: `packages/smoltalk/lib/util/reasoning.test.ts`
- Test: `packages/smoltalk/lib/clients/baseClient.test.ts`

**Interfaces:**
- Produces: `SmolConfig.reasoningSummary?: boolean`, with the doc comment "Ask the provider for a summary of the model's reasoning, returned in `PromptResult.reasoning`. Ignored by providers that cannot return one. Never turns thinking on."
- Produces: `joinReasoningTexts(texts: string[]): string` in `util/reasoning.ts`. It drops empty texts and joins the rest with `"\n\n"`. `responsesReasoningText` already does exactly this inline, so change it to call the new function. The separator then lives in one place.
- Produces: `withReasoningText(result: PromptResult): PromptResult` in `util/reasoning.ts`. When `result.reasoning` is absent and `joinReasoningTexts` of the thinking blocks' texts is not empty, it returns a copy with `reasoning` set to that text. Otherwise it returns `result` unchanged.
- Produces: `responsesReasoningParam(effort: SmolConfig["reasoningEffort"], summary: boolean): ResponsesReasoningParam | undefined` in `openaiResponses.ts`, with `type ResponsesReasoningParam = { effort?: "low" | "medium" | "high"; summary?: "auto" }`. It returns `undefined` when neither field is set.
- Produces: a private `finishResult(result: PromptResult, config: SmolConfig): PromptResult` on `BaseClient`, which repairs the tool calls and applies `withReasoningText`. Both `textSync` and `repairChunk` call it, so every finished reply goes through one function.
- Produces: `protected isReasoningModel(config: SmolConfig): boolean` on `BaseClient`. It returns false when `this.config.provider` is undefined. Otherwise it returns true when `resolveModelForProvider(this.config.provider, this.config.model, config.modelData ?? this.config.modelData)` is a text model with a `reasoning` field. It never reads `replayReasoning`. Task 2 uses it for Google.

- [ ] **Step 1: Write the request tests** in `openaiResponses.reasoning.test.ts`, in a new `describe("SmolOpenAiResponses reasoning summaries")`, using the file's `build` helper. The first three must fail before the change. The last three are guards: they pass before and after, and they must not be changed to fail.

```ts
it("asks for a summary on a reasoning model", () => {
  expect(build(REASONING_MODEL, { reasoningSummary: true }).reasoning).toEqual({ summary: "auto" });
});

it("keeps the effort when it asks for a summary", () => {
  expect(build(REASONING_MODEL, { reasoningSummary: true, reasoningEffort: "high" }).reasoning)
    .toEqual({ effort: "high", summary: "auto" });
});

it("asks for a summary even when records are not sent back", () => {
  expect(build(REASONING_MODEL, { reasoningSummary: true, replayReasoning: false }).reasoning)
    .toEqual({ summary: "auto" });
});

// Guards
it("leaves a model that does not reason alone", () => {
  expect("reasoning" in build(PLAIN_MODEL, { reasoningSummary: true })).toBe(false);
});

it("sends no summary when the option is off", () => {
  expect(build(REASONING_MODEL, { reasoningEffort: "high" }).reasoning).toEqual({ effort: "high" });
});

it("lets rawAttributes replace the reasoning object", () => {
  const request = build(REASONING_MODEL, {
    reasoningSummary: true,
    rawAttributes: { reasoning: { effort: "low" } },
  });
  expect(request.reasoning).toEqual({ effort: "low" });
});
```

- [ ] **Step 2: Write the helper tests** in `util/reasoning.test.ts`. All four fail before the change, because `withReasoningText` does not exist yet:

```ts
describe("withReasoningText", () => {
  const base = { output: null, toolCalls: [], model: "m" } as PromptResult;

  it("joins the thinking blocks' text into reasoning", () => {
    const result = withReasoningText({
      ...base,
      thinkingBlocks: [{ text: "first" }, { text: "second" }],
    } as PromptResult);
    expect(result.reasoning).toBe("first\n\nsecond");
  });

  it("keeps reasoning the provider already set", () => {
    const result = withReasoningText({
      ...base,
      reasoning: "from the provider",
      thinkingBlocks: [{ text: "block" }],
    } as PromptResult);
    expect(result.reasoning).toBe("from the provider");
  });

  it("leaves reasoning absent when no block has text", () => {
    const result = withReasoningText({ ...base, thinkingBlocks: [{ text: "" }] } as PromptResult);
    expect("reasoning" in result).toBe(false);
  });

  it("leaves reasoning absent when the reply has no thinking blocks", () => {
    expect("reasoning" in withReasoningText(base)).toBe(false);
  });
});
```

Then write the wiring tests in `baseClient.test.ts`, in a new `describe("reasoning from thinking blocks")`, using the file's existing `SpyClient`. Both fail before the change:

```ts
const thinkingReply: Result<PromptResult> = {
  success: true,
  value: { output: "hi", toolCalls: [], model: "gpt-4o", thinkingBlocks: [{ text: "thinking" }] },
};

it("textSync fills reasoning from thinking blocks", async () => {
  const result = await new SpyClient([thinkingReply]).textSync({ model: "gpt-4o", messages: [userMessage("hi")] });
  expect(result.success && result.value.reasoning).toBe("thinking");
});

it("textStream's done chunk fills reasoning from thinking blocks", async () => {
  const chunks: StreamChunk[] = [];
  for await (const chunk of new SpyClient([thinkingReply]).textStream({ model: "gpt-4o", messages: [userMessage("hi")] })) {
    chunks.push(chunk);
  }
  const done = chunks.find((chunk) => chunk.type === "done");
  expect(done?.type === "done" && done.result.reasoning).toBe("thinking");
});
```

- [ ] **Step 3: Run the tests and see the new ones fail**

Run: `cd packages/smoltalk && npx vitest run lib/clients/openaiResponses.reasoning.test.ts lib/util/reasoning.test.ts lib/clients/baseClient.test.ts`
Expected: exactly these nine fail: the first three request tests, the four helper tests, and the two wiring tests. The three request guards and every test that was already in these files pass.

- [ ] **Step 4: Implement**

Add `reasoningSummary` to `SmolConfig`. Add `isReasoningModel` to `BaseClient`, and change `asksForEncryptedReasoning` to keep its `replayRecords` check and call `isReasoningModel` for the registry part. In `buildRequest`, replace the `if (config.reasoningEffort)` block. Compute `responsesReasoningParam(config.reasoningEffort, config.reasoningSummary === true && this.isReasoningModel(config))`, and assign it to `request.reasoning` only when it is not `undefined`, so a request with neither option has no `reasoning` key, as today. `rawAttributes` is still applied last.

Write `joinReasoningTexts` and `withReasoningText` in `util/reasoning.ts`, and change `responsesReasoningText` to call `joinReasoningTexts`. In `BaseClient`, add `finishResult` and replace the two inline `repairToolCalls` spreads in `textSync` and `repairChunk` with calls to it.

- [ ] **Step 5: Run the tests and see them pass**

Run: `cd packages/smoltalk && npx vitest run lib/clients/openaiResponses.reasoning.test.ts lib/util/reasoning.test.ts lib/clients/baseClient.test.ts`
Expected: PASS

- [ ] **Step 6: Typecheck and commit**

Run: `pnpm typecheck`
Expected: no errors.

Write the commit message to a file and commit with `git commit -F <file>`. Subject: "reasoningSummary: ask OpenAI for a reasoning summary, and fill reasoning from thinking blocks".

### Task 2: Anthropic and Google

**Files:**
- Modify: `packages/smoltalk/lib/clients/anthropic.ts` (`resolveThinking`, and the `BudgetThinking` and `AdaptiveThinking` types above it)
- Modify: `packages/smoltalk/lib/clients/google.ts` (the `thinkingConfig` block in `buildRequest`)
- Test: `packages/smoltalk/lib/clients/anthropic.test.ts`, in the existing `describe("SmolAnthropic.buildRequest thinking normalization")`
- Test: `packages/smoltalk/lib/clients/google.buildRequest.test.ts`, in the existing `describe("SmolGoogle.buildRequest — thinking config")`

**Interfaces:**
- Consumes: `SmolConfig.reasoningSummary` and `BaseClient.isReasoningModel(config)` from Task 1.
- Produces: no new names. `ThinkingParam` gains an optional `display?: "summarized"` on both shapes.

- [ ] **Step 1: Write the Anthropic tests**, using the describe block's `clientFor(model)` and the file's `build(client, config)`. The first two fail before the change. The third is a guard that passes before and after.

```ts
it("asks for summarized adaptive thinking when reasoningSummary is set", () => {
  const { thinking } = build(clientFor("claude-opus-4-8"), {
    messages: [userMessage("hi")],
    reasoningEffort: "high",
    reasoningSummary: true,
  });
  expect(thinking).toEqual({ type: "adaptive", display: "summarized" });
});

it("asks for summarized budget thinking when reasoningSummary is set", () => {
  const { thinking } = build(clientFor("claude-haiku-4-5-20251001"), {
    messages: [userMessage("hi")],
    thinking: { enabled: true, budgetTokens: 8000 },
    reasoningSummary: true,
  });
  expect(thinking).toEqual({ type: "enabled", budget_tokens: 8000, display: "summarized" });
});

it("does not turn thinking on for reasoningSummary alone", () => {
  const { thinking } = build(clientFor("claude-opus-4-8"), {
    messages: [userMessage("hi")],
    reasoningSummary: true,
  });
  expect(thinking).toBeUndefined();
});
```

- [ ] **Step 2: Write the Google tests.** The file's `build(model, config)` makes a client with no provider, and `isReasoningModel` needs one. So add a `buildForGoogle(model, config)` next to it that passes `provider: "google"` to the `SmolGoogle` constructor and is otherwise the same. Leave `build` as it is, because the existing tests rely on it. The first test compares against the same request without the option, so it does not depend on which thinking field a model's branch builds. The first two fail before the change. The third is a guard that passes before and after.

```ts
it("adds includeThoughts to the thinking config an effort builds", () => {
  const without = buildForGoogle("gemini-3-flash-preview", { reasoningEffort: "high" });
  const withSummary = buildForGoogle("gemini-3-flash-preview", { reasoningEffort: "high", reasoningSummary: true });
  expect(withSummary.config.thinkingConfig).toEqual({
    ...without.config.thinkingConfig,
    includeThoughts: true,
  });
});

it("requests thought summaries for reasoningSummary alone", () => {
  const request = buildForGoogle("gemini-3-flash-preview", { reasoningSummary: true });
  expect(request.config.thinkingConfig).toEqual({ includeThoughts: true });
});

// Guard: gemini-2.0-flash has no `reasoning` field in the registry.
it("leaves a model that does not think alone", () => {
  const without = buildForGoogle("gemini-2.0-flash", {});
  const withSummary = buildForGoogle("gemini-2.0-flash", { reasoningSummary: true });
  expect(withSummary.config.thinkingConfig).toEqual(without.config.thinkingConfig);
});
```

- [ ] **Step 3: Run the tests and see the new ones fail**

Run: `cd packages/smoltalk && npx vitest run lib/clients/anthropic.test.ts lib/clients/google.buildRequest.test.ts`
Expected: exactly four fail: the first two Anthropic tests and the first two Google tests. The two guards and every existing test pass.

- [ ] **Step 4: Implement**

In Anthropic, leave the two return paths of `resolveThinking` as they are. Add `display: "summarized"` in one place, in `buildRequest` right after it calls `resolveThinking`: when `config.reasoningSummary` is true and `thinking` is defined, use `{ ...thinking, display: "summarized" }`. Do not add `display` to each branch. Anthropic needs no registry check, because `display` only goes on thinking the caller already turned on.

In Google's `buildRequest`, leave the three existing `thinkingConfig` branches as they are. Add one step after them: when `config.reasoningSummary` is true and `this.isReasoningModel(config)`, set `genConfig.thinkingConfig = { ...genConfig.thinkingConfig, includeThoughts: true }`. That one line covers both "a branch built a config" and "no branch did".

No change to where the text lands. The thought parts already become `thinkingBlocks`, and Task 1's `withReasoningText` copies their text into `reasoning`.

- [ ] **Step 5: Run the tests and see them pass**

Run: `cd packages/smoltalk && npx vitest run lib/clients/anthropic.test.ts lib/clients/google.buildRequest.test.ts`
Expected: PASS

- [ ] **Step 6: Typecheck and commit**

Run: `pnpm typecheck`
Expected: no errors.

Commit subject: "reasoningSummary: summarized thinking on Anthropic, thought summaries on Gemini".

### Task 3: Live test and documentation

**Files:**
- Modify: `packages/smoltalk/lib/clients/openai-responses.live.test.ts`
- Modify: `CLAUDE.md` and `AGENTS.md` (they are separate files with the same sections, so edit both the same way)
- Modify: `packages/smoltalk/README.md`, where it lists `SmolConfig` options

**Interfaces:**
- Consumes: everything from Tasks 1 and 2.

- [ ] **Step 1: Write the live test**, inside the existing `describe.runIf(haveKey)` pattern:

```ts
describe.runIf(haveKey)("OpenAI Responses - reasoning summary", () => {
  it("returns a summary in reasoning", { timeout: 120_000 }, async () => {
    const result = await text({
      model: "gpt-5-mini",
      provider: "openai-responses",
      reasoningEffort: "high",
      reasoningSummary: true,
      messages: [userMessage("A farmer has 17 sheep and all but 9 run away. How many are left? Answer in one word.")],
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.reasoning?.length ?? 0).toBeGreaterThan(0);
  });
});
```

The riddle and the high effort make the model think enough to produce a summary. At low effort on an easy prompt, the experiment got no summary.

- [ ] **Step 2: Run it**

Run: `cd packages/smoltalk && OPENAI_API_KEY=… npx vitest run lib/clients/openai-responses.live.test.ts -t "reasoning summary"`
Expected: PASS. If OpenAI answers that the organization must be verified, stop and tell the owner. Do not change the test to pass.

- [ ] **Step 3: Document it**

In `CLAUDE.md`, add a "Reasoning summaries" subsection at the end of "Reasoning sent back to the model". `AGENTS.md` has no such section, so put the same subsection there at the end of "Thought Signatures / Extended Thinking". The subsection should contain:
- the provider table from this plan's Background;
- that the option never turns thinking on;
- that it applies only to models the registry marks as reasoning, checks only the registry, and so still works with `replayReasoning: false`;
- that Opus 4.7 and the Claude 5 models default to `display: "omitted"`, so they return empty thinking text without the option;
- that `PromptResult.reasoning` is filled from thinking blocks for every provider;
- that `rawAttributes` still replaces the whole `reasoning` object;
- that OpenAI may refuse the request from an organization it has not verified.

In the README, add one line for `reasoningSummary` next to `reasoningEffort`.

- [ ] **Step 4: Commit**

Commit subject: "reasoningSummary: live test and docs".

## After this plan: agency-lang

These steps belong to a separate agency-lang plan, once a smoltalk release with this change exists:

- Add `reasoningSummary` to the `llm()` options in `lib/stdlib/llm.ts` and to the type checker's option list in `lib/typeChecker/builtins.ts`. `toSmolConfig` already forwards unknown keys through `metadata`. Check that it reaches smoltalk.
- In the agent, set `reasoningSummary: true` and print the first line of `data.result.reasoning` in the `onLLMCallEnd` callback in `lib/agents/agency-agent/lib/trace.agency`, next to the narration line.
- GPT models default to Chat Completions, which cannot return a summary. Whether the agent should send GPT models through `openai-responses` is a separate decision for the owner.

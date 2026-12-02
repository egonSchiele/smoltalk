# Review: Reasoning Summaries Implementation Plan

Reviewed against the worktree at `a0f91b2`. The design is sound: one boolean
option, each client translates it, and one `finishResult` in `BaseClient`
fills `reasoning` for both the sync and stream paths. I checked the code
the plan names. Every client goes through `BaseClient.textSync` or
`textStream`. The Anthropic SDK (0.109.0) has `display?: 'summarized' |
'omitted'` on both thinking shapes. Nothing in the package reads
`PromptResult.reasoning` back into a request, so filling it from thinking
blocks cannot break the "never as text" rule. I agree with Decision 4.

The findings below are ordered by severity.

## Must fix before implementing

### 1. `AGENTS.md` has no "Reasoning sent back to the model" section

Task 3 Step 3 says `CLAUDE.md` and `AGENTS.md` "are separate files with the
same sections". They are not. `AGENTS.md` has no "Reasoning sent back to the
model" section. Its closest section is "Thought Signatures / Extended
Thinking" (line 78). An implementer can't follow the step as written for
`AGENTS.md`.

**Fix:** For `AGENTS.md`, say where the subsection goes. Either put it under
"Thought Signatures / Extended Thinking", or add a short top-level
"Reasoning summaries" section.

### 2. Factoring out `isReasoningModel` can make `replayReasoning: false` turn off summaries

`asksForEncryptedReasoning` gets the provider and model from
`this.replayTarget(config)`, and it returns `false` early when
`!target.replayRecords`:

```ts
const target = this.replayTarget(config);
if (target === undefined || !target.replayRecords) {
  return false;
}
const entry = resolveModelForProvider(target.provider, target.model, …);
```

The plan says "factor the registry lookup out" but doesn't say where the
`replayRecords` check goes. If the new method keeps it, a caller who sets
`replayReasoning: false` loses summaries too, and no test catches it.

**Fix:** State in the plan that `isReasoningModel` checks only the registry,
and that `asksForEncryptedReasoning` keeps the `replayRecords` check. Add a
request test:

```ts
it("asks for a summary even when records are not sent back", () => {
  expect(build(REASONING_MODEL, { reasoningSummary: true, replayReasoning: false }).reasoning)
    .toEqual({ summary: "auto" });
});
```

Also note that `replayTarget` is `undefined` when the client has no
`provider`, as with `new SmolOpenAiResponses({ model })`. With this lookup,
such a client never gets a summary. That's probably fine, since `getClient`
always sets a provider, but the plan should say it's intended.

### 3. Google sends `includeThoughts` to a model that doesn't think

Task 2 adds `includeThoughts: true` whenever `reasoningSummary` is set, even
when no thinking branch ran. For `openai-responses`, the plan gates the
option on the registry's `reasoning` field because OpenAI refuses reasoning
settings on a model that doesn't reason (Review Focus 1). Google gets no such
gate. The registry has non-thinking Gemini models, such as
`gemini-2.0-flash`, which has no `reasoning` field. I haven't checked
whether Gemini refuses a `thinkingConfig` on that model, or only ignores it.
Either way, the plan's own rule says to leave such a model's request as it
was.

**Fix:** Apply the same registry check before adding `includeThoughts`, and
add a test like the OpenAI one:

```ts
it("leaves a model that does not think alone", () => {
  const without = build("gemini-2.0-flash", {});
  const withSummary = build("gemini-2.0-flash", { reasoningSummary: true });
  expect(withSummary.config.thinkingConfig).toEqual(without.config.thinkingConfig);
});
```

`isReasoningModel` would then be useful outside `openaiResponses.ts`. It
could go in `BaseClient` (it needs `this.config.provider` and `model`)
instead of being private to one client.

## Should fix

### 4. The "see them fail" steps say the wrong number of tests fail

Task 1 Step 3 says "the five request tests … fail". Three of the five pass
before any change:

- "leaves a model that does not reason alone": `reasoning` is undefined today.
- "sends no summary when the option is off": today's request is already `{ effort: "high" }`.
- "lets rawAttributes replace the reasoning object": `rawAttributes` already wins today.

Task 2 Step 3 says "the five new tests fail". "does not turn thinking on
for reasoningSummary alone" already passes.

A subagent told to "see them fail" may rewrite a passing guard test until it
fails, or stop and report a problem that isn't there. **Fix:** Name the
tests that must fail (two in Task 1's request block, all three helper tests,
and four in Task 2). Label the others as guards that pass before and after.

### 5. No test shows that `finishResult` is wired in

The helper tests check `withReasoningText` by itself. Nothing checks that
an Anthropic or Google result coming out of `textSync`, or a `done` chunk
from `textStream`, actually has `reasoning` filled. That wiring is the main
promise of the change ("a caller reads one field for every provider"), and
it's the part most easily lost in a refactor. Review Focus 4 says Task 1
pins this "for the helper, which every provider goes through", but no test
checks the "goes through" part.

**Fix:** Add two tests in Task 1 using a small `BaseClient` subclass whose
`_textSync` returns a result with `thinkingBlocks` and no `reasoning`. One
test calls `textSync`, the other reads the `done` chunk from `textStream`.
Both expect `reasoning` to be set. Also add the case with no
`thinkingBlocks` field at all, next to the empty-text case, because that's
the common reply.

## Nits

### 6. `request.reasoning = undefined` changes the request's shape

`request.reasoning = responsesReasoningParam(...)` always sets the key, so
a request with neither option now has `reasoning: undefined` where before
it had no key. JSON serialization drops it and `toEqual` ignores it, so
nothing breaks. Still, Review Focus 1 asks for "the same request as
without it". Assigning only when the result is defined keeps the shape
exactly as before:

```ts
const reasoning = responsesReasoningParam(config.reasoningEffort, wantsSummary);
if (reasoning !== undefined) {
  request.reasoning = reasoning;
}
```

### 7. Check Anthropic's default `display`

The plan doesn't say which Claude models already return summarized thinking
by default and which default to `"omitted"`. If every model smoltalk
supports already defaults to summarized, the Anthropic half of Task 2
changes nothing today, though it's still harmless and protects against a
default changing later. One line in the CLAUDE.md subsection saying which
is true would save the next reader from looking it up.

## Open question for the owner

Decision 4 changes what `reasoning` holds for Anthropic and Google callers
whether or not they set the option. The plan already flags this, and I
think it's the right call. It belongs in the release notes when the owner
publishes.

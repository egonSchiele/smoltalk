# Gemini: a function call with no thought signature still goes back — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tool loop on Gemini no longer stops with `400 Function call is missing a thought_signature in functionCall parts` when a model reply's function calls have no signature to send back.

**Architecture:** Gemini checks that the first function call of every model turn in the current turn carries the `thoughtSignature` it was sent with. smoltalk sends back the signatures it keeps (`ToolCall.toGoogle()`). Two cases have none to send. In the first, smoltalk's parsed reply has no signature on any call. Perry's trace `aROYY8gPfxzsP36eTL2q_` has three such replies from `gemini-4-hydrogen` out of 28 with tool calls, and each made the next request fail. The raw response wasn't logged, so we don't know whether Gemini sent no signature, or put it on the text part, where smoltalk's parser drops it (`google.ts:651` sync, `google.ts:799` stream). In the second case, another provider's model made the tool call earlier in a chat that has since moved to Gemini. Google documents a placeholder for both cases: the signature `"skip_thought_signature_validator"` passes validation. `AssistantMessage.toGoogleMessage` puts it on the message's first function call part when that part has no signature. It does this for every model message in the history, not only the current turn's (Gemini checks only the current turn, and the placeholder is harmless on older ones), which keeps the code simple. The placeholder goes only into the request being built. The stored `ToolCall` and `AssistantMessage` never hold it, so a saved chat keeps only real signatures. `toGoogleMessage` is the only code that builds Google function call parts, so this one change covers the sync path, the stream path and both requests of the tools-plus-format path.

**Measured 2026-12-10** (a model turn with two parallel calls, then their results):

| Model | No signature | Placeholder on the first call |
|---|---|---|
| `gemini-2.5-flash-lite` | OK | OK |
| `gemini-2.5-flash` | 400 | OK |
| `gemini-3-flash-preview` | 400 | OK |
| `gemini-4-hydrogen` | 400 | OK |

Every model tested accepts the placeholder, so it goes on every Gemini request, with no check on the model.

**What the trace shows** (every Gemini reply with tool calls in `aROYY8gPfxzsP36eTL2q_`):

| | Replies | First call signed |
|---|---|---|
| Tools only (none had text) | 15 | 15 |
| Tools + response format, text before the calls | 11 | 8 |
| Tools + response format, no text | 2 | 2 |

All three unsigned replies had text before their calls, went through the tools-plus-format path non-streamed, and were the first reply of a research subagent run. One other first reply with text (21:37:45) was signed, so text alone doesn't decide it.

**Tech Stack:** TypeScript, vitest, `@google/genai`.

**Spec:** None. Diagnosis: Perry trace `aROYY8gPfxzsP36eTL2q_` in `~/.agency-agent/perry-log.jsonl`, replies at 21:25:16, 21:33:08 and 22:16:55. 22 replays of the 21:25:16 request all came back with a signature on the first call, so the unsigned reply can't be reproduced on demand. Google: https://ai.google.dev/gemini-api/docs/thought-signatures ("FAQs", dummy signatures). Review: `/Users/adityabhargava/smoltalk/.worktrees/gemini-missing-signature/docs/superpowers/plans/2026-12-10-gemini-missing-signature-review.md`.

## Global Constraints

- All work is in `packages/smoltalk/` of `~/smoltalk`, in the worktree `/Users/adityabhargava/smoltalk/.worktrees/gemini-missing-signature` (branch `gemini-missing-signature`), never on `main`.
- A call that has a real signature is sent exactly as today. Only the **first** function call part of a model message gets the placeholder. Later calls in the same message are left alone, since Gemini puts a signature only on the first call of a parallel batch.
- An empty-string signature counts as missing: `toGoogle()` omits it, and a first call with `""` gets the placeholder. `ToolCallJSONSchema` accepts any string, so a saved chat or a caller can hold `""`.
- No change to `PromptResult`, or to the stored fields and JSON of `ToolCall` and `AssistantMessage`. The placeholder exists only in the `Content` that `toGoogleMessage` returns.
- Other providers' conversions (`toOpenAIMessage`, `toAnthropicMessage`, …) do not change.
- Tests run with `pnpm --filter smoltalk test -- --run`, which leaves out `*.live.test.ts`. Never run a bare `vitest run` over a folder: it picks up live tests and calls every provider whose key is in the shell.
- No edits to `CHANGELOG.md` or the version. The PR description says the next release can be a patch (0.21.4): nothing exported changes.

## Out of scope

- Logging when the placeholder is used.
- Changing the parser to keep a text part's signature. See Follow-ups: first find out whether that is where the signature went.
- The agency-lang and Perry bumps: see Follow-ups.

## Review Focus

1. **A real signature is never overwritten**, on the first call or any other. (Task 1 tests.)
2. **The stored message is unchanged** after `toGoogleMessage`: its tool calls' `thoughtSignature` and `toJSON()` are the same before and after. (Task 1 test.)
3. **Only the first function call part gets it**, even when thought parts or text come before it in `parts`. (Task 1 tests.)
4. **The API accepts it**, on Gemini 2.5, Gemini 3 and `gemini-4-hydrogen`, with and without call ids. (Task 2 live test.)

---

### Task 1: Put the placeholder on a first function call that has no signature

**Files:**
- Modify: `packages/smoltalk/lib/classes/message/AssistantMessage.ts` (`toGoogleMessage`)
- Modify: `packages/smoltalk/lib/classes/ToolCall.ts` (`toGoogle`: omit an empty signature)
- Test: `packages/smoltalk/lib/clients/google.thoughtSignature.test.ts`

**Interfaces:** none new. The placeholder is a module-private constant, `SKIP_THOUGHT_SIGNATURE`, in `AssistantMessage.ts`; the tests write the string out.

- [ ] **Step 1: Write the tests** in a new `describe("Google: a function call with no thought signature")`. Each says whether it fails before the change:
  1. *(fails before)* An `AssistantMessage` with text and two `ToolCall`s, neither with a signature. In `toGoogleMessage()`'s `parts`, the first `functionCall` part has `thoughtSignature === "skip_thought_signature_validator"`, and the second has none.
  2. *(passes before and after)* The first call has `thoughtSignature: "SIG"` and the second none. The first keeps `"SIG"`, and the second has none.
  3. *(fails before)* The first call has none and the second has `"SIG"`. The first gets the placeholder, and the second keeps `"SIG"`.
  4. *(fails before)* The message has a thinking block (a thought part with its own signature) and one unsigned call. The thought part keeps its signature, and the function call part gets the placeholder.
  5. *(fails before)* The first call has `thoughtSignature: ""` and the second also `""`. The first gets the placeholder, and the second has no `thoughtSignature` key.
  6. *(passes before and after)* A message with text only, and one with no content and no tool calls: no part has a `thoughtSignature`.
  7. *(passes before and after)* After `toGoogleMessage()`, each `ToolCall`'s `thoughtSignature` is still `undefined`, and `message.toJSON()` deep-equals its value from before the call.
  8. *(fails before)* Through the client: `SmolGoogle`'s `buildRequest` (as `google.buildRequest.test.ts` calls it) with a user message, the unsigned assistant message and a `ToolMessage` gives `contents[1].parts`, whose first function call part has the placeholder.
- [ ] **Step 2: Run** `pnpm --filter smoltalk exec vitest run lib/clients/google.thoughtSignature.test.ts`. Expect tests 1, 3, 4, 5 and 8 to fail, and 2, 6 and 7 to pass. The passing ones guard against regressions: don't change them to make them fail.
- [ ] **Step 3: Implement.** In `ToolCall.toGoogle()`, set `thoughtSignature` only when it is a non-empty string (`if (this._thoughtSignature)`). In `toGoogleMessage`, mark the first call in the existing loop. `toGoogle()` returns a new object each time, so set the field on it directly, with no copy:

  ```ts
  if (this.toolCalls) {
    let first = true;
    for (const tc of this.toolCalls) {
      const part = tc.toGoogle();
      if (first && !part.thoughtSignature) {
        // Gemini refuses a model turn whose first function call has no
        // signature. A Gemini reply sometimes reaches us with none, and a call
        // another provider made never has one. Google's documented placeholder
        // passes validation. Gemini checks only the current turn; older turns
        // get it too, which is harmless.
        // https://ai.google.dev/gemini-api/docs/thought-signatures
        part.thoughtSignature = SKIP_THOUGHT_SIGNATURE;
      }
      first = false;
      parts.push(part);
    }
  }
  ```
- [ ] **Step 4: Run** `pnpm --filter smoltalk test -- --run` (covers the `toGoogleMessage` tests in `lib/classes/message/message.test.ts` too) and `pnpm --filter smoltalk typecheck`. Expect all to pass.
- [ ] **Step 5: Commit:** `Gemini: send a placeholder thought signature when a function call has none`.

### Task 2: Live test that Gemini accepts the placeholder

**Files:**
- Create: `packages/smoltalk/lib/clients/google.missingSignature.live.test.ts`

- [ ] **Step 1: Write the test,** in the style of `google.webSearchMix.live.test.ts` (`describe.runIf(haveKey)`, 60 s timeout). Each case calls `text()` with a `getWeather` tool and these messages: the user's question, an `AssistantMessage` with two unsigned `getWeather` calls, and their two `ToolMessage` results. Check only `r.success`: a 400 rejects the call, and the model may call `getWeather` again and return no text, so checking `output` would fail at random. Three cases, one call each:
  - `gemini-4-hydrogen` (the model that failed), with call ids shaped like production (`call_14133138282172410008`, `call_14133138282172408537`).
  - `gemini-3-flash-preview`, with ids `""` (Gemini 3 preview sends none).
  - `gemini-2.5-flash`, with ids like the first case.

  All three answered 400 without the placeholder (measured above), so the test fails if it is lost.
- [ ] **Step 2: Run** `pnpm --filter smoltalk exec vitest run lib/clients/google.missingSignature.live.test.ts` with `GEMINI_API_KEY` set. Expect all three to pass. Then check that the test catches the bug, with Task 1's commit at `HEAD`:

  ```bash
  git checkout HEAD~1 -- packages/smoltalk/lib/classes/message/AssistantMessage.ts packages/smoltalk/lib/classes/ToolCall.ts
  pnpm --filter smoltalk exec vitest run lib/clients/google.missingSignature.live.test.ts   # expect three 400s
  git checkout HEAD -- packages/smoltalk/lib/classes/message/AssistantMessage.ts packages/smoltalk/lib/classes/ToolCall.ts
  ```

  Don't use `git stash`: every worktree of this repo shares one stash.
- [ ] **Step 3: Commit:** `Gemini: live test for a function call with no thought signature`.

### Task 3: Document it and open the PR

**Files:**
- Modify: `CLAUDE.md` ("Reasoning sent back to the model", after the signed-thinking item)

- [ ] **Step 1:** Add two sentences: a Gemini message whose first function call has no signature (smoltalk's parsed reply had none, or another provider made the call) goes back with Google's placeholder on that call, in every turn of the history, because Gemini refuses it otherwise; the placeholder is never stored.
- [ ] **Step 2:** Run `pnpm --filter smoltalk test -- --run` and `pnpm --filter smoltalk typecheck`. The repo has no format or lint scripts.
- [ ] **Step 3:** Commit, push, and open the PR. The description holds the diagnosis, both tables, and two notes: the raw Gemini response wasn't logged, so it's unknown whether Gemini sent no signature or smoltalk dropped one from a text part (see Follow-ups), and the release can be 0.21.4.

## Follow-ups (after the PR merges)

1. Release smoltalk 0.21.4.
2. agency-lang pins `"smoltalk": "0.21.3"` exactly: bump it to `0.21.4`, and release agency-lang.
3. Perry: bump agency-lang. Hand check: a Gemini chat that runs the research subagent through several rounds of `fetchMarkdown`.
4. Find out whether Gemini puts the signature on the text part when a reply has text before its calls. If it does, smoltalk's parser is dropping a real signature, and the placeholder hides that, and Google says a placeholder can make the model reason worse. One way: replay the 21:25:16 request (tools plus a response format, the research prompt) with raw responses logged, until a reply's calls come back unsigned. While there, check whether Gemini minds a thought part sent back with `thoughtSignature: ""`: the parser stores `part.thoughtSignature || ""` on a thinking block (`google.ts` sync and stream paths), and `toGoogleMessage` sends it back as is (raised in PR #91's review).

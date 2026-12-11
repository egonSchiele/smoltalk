# Review: Gemini, a function call with no thought signature still goes back

Plan: `2026-12-10-gemini-missing-signature.md`. Reviewed 2026-12-10 against the
worktree's code (`AssistantMessage.toGoogleMessage`, `ToolCall.toGoogle`,
`google.ts`) and the Perry trace the plan cites.

## Verdict

The fix is in the right place and is the right size. `toGoogleMessage` is the
only code that builds Google function call parts (`ToolCall.toGoogle()` has
no other caller), so one change there covers the sync path, the stream path
and both requests of the tools-plus-format path. `toGoogle()` returns a new
object on every call, so the stored `ToolCall` can't be changed by accident.
No existing test checks that an unsigned call goes out with no signature, so
nothing should break.

Two steps can't be run as written (1 and 2 below). Fix them before you start.
The rest are smaller.

## Must fix

### 1. Task 2, Step 2: there is nothing to stash, and stashing is unsafe here

Task 1, Step 5 commits the change, so in Task 2, Step 2 the working tree is
clean and `git stash` has nothing to put away. Also, every worktree in this
repo shares one stash stack, and other sessions push and pop it. Check the
file out from the commit before Task 1 instead:

```bash
# Task 1's commit is HEAD here (Task 2 is not committed yet)
git checkout HEAD~1 -- packages/smoltalk/lib/classes/message/AssistantMessage.ts
pnpm --filter smoltalk exec vitest run lib/clients/google.missingSignature.live.test.ts   # expect two 400s
git checkout HEAD -- packages/smoltalk/lib/classes/message/AssistantMessage.ts
```

### 2. Task 3, Step 2: the commands are wrong

- The repo has no format or lint scripts. The root has `build`, `test`,
  `typecheck`, `doc`. Use `pnpm --filter smoltalk typecheck`.
- `pnpm --filter smoltalk exec vitest run` runs **every live test** too,
  against every provider whose key is set in the shell. Use
  `pnpm --filter smoltalk test -- --run`; the `test` script already excludes
  `*.live.test.ts`.

The same issue, but smaller, in Task 1, Step 4: `vitest run lib/clients/google`
matches `google.live.test.ts` and `google.webSearchMix.live.test.ts`, which
run when `GEMINI_API_KEY` is set. It also skips `lib/classes/message/*.test.ts`,
which has the other `toGoogleMessage` tests (`message.test.ts:170-185`,
`:228-260`). Run `pnpm --filter smoltalk test -- --run` instead.

## Should fix

### 3. The diagnosis is stated more strongly than the trace shows

The Architecture section says "A Gemini reply sometimes arrives with no
signature on any call." The trace can't show that. Each `promptCompletion`
event in `perry-log.jsonl` holds smoltalk's **parsed** `PromptResult`, not
Gemini's raw parts. And the parser throws away a signature that comes on a
text part:

- sync, `google.ts:651`: a text part with no `thought` flag adds only its
  `text`; its `thoughtSignature` is dropped.
- stream, `google.ts:799`: the same, and a part with empty text and only a
  signature is skipped completely.

So two explanations are still possible: Gemini sent no signature, or Gemini
put it on the text part and smoltalk dropped it. Here is what the trace shows
(every Gemini reply in `aROYY8gPfxzsP36eTL2q_` with tool calls):

| | Replies | First call signed |
|---|---|---|
| Tools only (none had text) | 15 | 15 |
| Tools + response format, text before the calls | 11 | 8 |
| Tools + response format, no text | 2 | 2 |

All three unsigned replies (21:25:16, 21:33:08, 22:16:55) had text before the
calls (1,307, 434 and 829 characters). All three went through the
tools-plus-format path, non-streamed. All three were the first reply of a
research subagent run (new `system` + `user` messages). But one first reply
with text (21:37:45) was signed, so text alone doesn't decide it.

This doesn't change the fix: the placeholder works in both cases. But it
changes what the plan and the PR should say. If smoltalk is dropping a real
signature, that's a smoltalk bug, and the placeholder hides it. Google says a
dummy signature can make the model reason worse.

- Change the sentence to "smoltalk's parsed reply had no signature on any
  call", and say in the PR description that the raw response wasn't logged.
- Add a follow-up: find out whether Gemini puts the signature on the text
  part when the reply has text before its calls. One way: replay the 21:25:16
  request with raw logging until a reply comes back unsigned. This is not the
  "logging when the placeholder is used" item that is out of scope; it's a
  check of smoltalk's parser.

### 4. Live test: check only for success, and match the request shape from production

- "Expect `success` and a non-empty `output`" can fail randomly. With
  `getWeather` still in the tools, the model can call it again and return no
  text. The bug is a 400, so check only `r.success` (a 400 rejects; see the
  note in `google.webSearchMix.live.test.ts`).
- In production, `gemini-4-hydrogen` sent ids (`call_14133138282172410008`),
  and smoltalk sends them back as `functionCall.id`. Make one test case use
  ids like that and one use `""` (Gemini 3 preview sends no ids), so both
  request shapes are tested.
- Consider adding `gemini-4-hydrogen` to the models, since it's the model
  that failed. It's in the registry (`models.ts:1494`) and in the plan's table.

### 5. Treat an empty-string signature as missing

`ToolCallJSONSchema` accepts any string, so a saved chat or a caller can have
`thoughtSignature: ""`. `toGoogle()` sends it because it only checks
`!== undefined`. Gemini will probably reject `""` the same way it rejects a
missing signature (not checked).
Check for "missing" with `!part.thoughtSignature`, and add a test case with
`""`.

## Minor

### 6. The implementation can be simpler

No copy is needed: `toGoogle()` returns a fresh object, and nothing else
holds it. A flag in the existing loop is enough, and it avoids a ternary or
a spread:

```ts
if (this.toolCalls) {
  let first = true;
  for (const tc of this.toolCalls) {
    const part = tc.toGoogle();
    if (first && !part.thoughtSignature) {
      // Gemini refuses a model turn whose first function call has no
      // signature. A Gemini reply sometimes reaches us with none, and a call
      // another provider made never has one. Google's documented placeholder
      // passes validation:
      // https://ai.google.dev/gemini-api/docs/thought-signatures
      part.thoughtSignature = SKIP_THOUGHT_SIGNATURE;
    }
    first = false;
    parts.push(part);
  }
}
```

### 7. Step 2's expected failures

Name which Task 1 tests should fail before the change: the first, third,
fourth and the `buildRequest` case. The second, fifth and sixth pass before
and after; they guard against regressions. Writing this down stops someone
from "fixing" a test that was never supposed to fail.

### 8. Every model turn gets the placeholder, not only the current one

Gemini checks only the current turn. The plan puts the placeholder on every
unsigned model message in the history. That's harmless and simpler, but say
so in the code comment or the CLAUDE.md paragraph, so a later reader doesn't
"fix" it.

## Checked and fine

- Review focus 1 to 3 are covered by the Task 1 tests as listed.
- Placing it after thought parts and text: the change only looks at function
  call parts, so a thought part's own signature is untouched (the fourth
  test).
- Calls from another provider: their `ToolCall`s have no signature, and
  `thinkingBlocksFor(target)` already drops their thinking blocks, so they
  get the placeholder and nothing else.
- `replayReasoning: false` doesn't affect it, which is right: Gemini
  requires the signature during tool use regardless.
- The patch release (0.21.4) and no CHANGELOG edit both match the
  project rules.

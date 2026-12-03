# Review: Anthropic replies with hosted web search go back unchanged

Plan: `2026-12-02-anthropic-reply-replay.md`. Checked against `main` at `b84724b`
and agency-lang at `9c42c3138`.

The approach is sound. Keeping the reply's content list as a `ReasoningRecord`
uses the plumbing agency-lang already has: `buildReplyMessage` passes
`completion.reasoningRecord` through `ReasoningRecordSchema`, and `deepFreeze`
does recurse into the record, so Review Focus 2 is a real case. Keeping the
record only for replies the rebuild gets wrong limits the risk. The problems
below are in the details.

## Must fix

### 1. The rule makes a record for web searches with no thinking

`rebuildLosesOrder` is true "when a block's type is not `thinking`, `text` or
`tool_use`". A plain web search reply, `[server_tool_use,
web_search_tool_result, text]`, has such a block, so it gets a record. That
breaks:

- Task 3's own test: "The existing `fakeWebSearchStream` (no thinking) still
  gives no `reasoningRecord`". That fixture is exactly this reply.
- Global Constraint 1 ("Replies that do not need it get no record").

Without thinking, the API has nothing to check, and today's rebuild works. The
rule should require a thinking block:

```ts
export function rebuildLosesOrder(content: { type: string }[]): boolean {
  if (content.some((b) => b.type === "redacted_thinking")) return true;
  if (!content.some((b) => b.type === "thinking")) return false;
  let seenOther = false;
  for (const block of content) {
    if (block.type === "thinking") {
      if (seenOther) return true;
    } else {
      seenOther = true;
      if (block.type !== "text" && block.type !== "tool_use") return true;
    }
  }
  return false;
}
```

Add `[server_tool_use, web_search_tool_result, text]` → false to Task 1's
tests.

### 2. `replayReasoning: false` turns the fix off

`replayableReasoning(target)` calls `canReplay`, which first checks
`target.replayRecords`. A caller with `replayReasoning: false` gets the
rebuild, and the API refuses it, as it does today. CLAUDE.md says the option
"never removes Anthropic or Google thinking blocks, because those providers
require them during tool use". This record carries those thinking blocks, so
the same promise applies.

Fix: in `toAnthropicMessage`, match the record on provider (and model; see
item 4) without reading `replayRecords`. Don't go through
`replayableReasoning`. Add a test: a target with `replayRecords: false` still
sends the kept list. Update the CLAUDE.md paragraph on turning replay off.

### 3. Task 1 breaks the typecheck, and the plan doesn't catch it until Task 2

`chatReasoningFields` in `lib/util/reasoning.ts` has a `switch` over
`record.format` with a return in each case and no default. Adding
`"anthropicContent"` to `ReasoningFormat` makes it a compile error ("Function
lacks ending return statement"). Task 1 doesn't list that file and doesn't
run `typecheck`. Vitest won't report the error, so Task 1 passes, and Task 2
starts on a broken tree.

Add to Task 1:

```ts
    case "responsesItems":
    case "anthropicContent":
      // Input items or content blocks of their own, not chat fields.
      return {};
```

Add `pnpm --filter smoltalk typecheck` to Task 1 Step 4.

## Should fix

### 4. A model switch mid-loop still fails

Review Focus 4 sends the rebuild when the model changes. For these replies
the rebuild is the request the API refuses. CLAUDE.md says thinking blocks
match "by provider only, because Anthropic asks for blocks to be passed back
after a model switch". The same reasoning seems to apply to this list. I
can't tell from the code whether the API's "cannot be modified" check still
fires after a model switch. Either:

- match on provider only, like thinking blocks, and add a live check that
  sends the list to a different Claude model; or
- keep the model match and say in the CLAUDE.md paragraph that a model
  switch in the middle of a tool loop still fails for these replies.

The first option seems more consistent.

### 5. The tool-call check only goes one way

`replayAnthropicContent` drops a `tool_use` the message no longer has (the
handoff case). It doesn't check the opposite case: the message has a tool
call that the record lacks, for example one a caller added. Replay would
silently leave it out, and the next request would carry a `tool_result` with
no matching `tool_use`. If any `toolCalls` id is missing from the record,
fall back to the rebuild. Add a test.

### 6. Say which text is compared

`this.content` returns `JSON.stringify(...)` when `_content` is a
`TextPart[]` (`contentToString` in `BaseMessage.ts`). That never equals the
joined text blocks, so such a message would always fall back. Compare against
the same join the rebuild uses (`_content.map((p) => p.text).join("")`, or
the string, or `""` for null). Add a test with `TextPart[]` content.

### 7. Streaming: text blocks start without `citations`

The existing fixture starts its text block as `{ type: "text", text: "" }`,
with no `citations` field. "Pushes `citations_delta`'s `citation` onto
`citations`" will throw unless it creates the array first. The Task 3 test
doesn't include a text block, even though Review Focus 5 names
`citations_delta`. Add a text block with a citation to the streamed reply,
after the second thinking block. Also add a `redacted_thinking` block, which
arrives whole at `content_block_start`.

In the Task 3 test, both sides of the "streamed equals sync" check come from
fixtures written by hand. Write the sync fixture in the exact shape the API
returns (text blocks with `citations: [...]` or `citations: null`), so the
check means something. The live test in item 8 is the real check.

### 8. The live test covers one path, and it may always skip

- Perry streams or not; whichever it does, the streamed list is the one put
  back together by hand, so it is the more likely to be wrong. Run the live
  test on both `textSync` and `textStream`.
- The test skips unless the model happens to pick the interleaved order. If
  it skips every time, nothing was checked. Print the order the reply came
  in, and in Step 2 report whether it ran or skipped. A system prompt like
  "think after each search, then call `lookup`" should make the order more
  likely.
- Also send the replayed list once with the `tool_use` removed (the handoff
  case, Review Focus 1). That leaves a thinking block last in the assistant
  message, and it's worth confirming the API accepts that.

## Smaller points

- **`replayTarget` can be undefined.** `BaseClient.replayTarget` returns
  `undefined` when the client was built with no provider. The plan's
  `anthropicContentRecord(content, target: ReplayTarget)` doesn't accept that.
  Treat undefined as "no record", like `reasoningFromParts` does, and note
  that `new SmolAnthropic({ model })` built by hand doesn't get the fix.
- **The fallback still fails.** When the text was edited or the model
  changed, the rebuild goes out, and the API refuses it for these replies. A
  `logger.debug` line saying why the kept list wasn't used would make the
  next Perry failure quick to diagnose.
- **Record size.** `web_search_tool_result` blocks carry `encrypted_content`
  for every result. Four searches can add tens of KB to each saved chat
  message, and `hostedToolResults.raw` already holds the same blocks. That's
  acceptable, but mention it in the CLAUDE.md paragraph.
- **`pause_turn`.** A paused reply ends with a `server_tool_use` and has to
  go back as it came. Once item 1 is fixed, a paused reply that has thinking
  gets a record and goes back whole, which is right. A paused reply with no
  thinking still uses the rebuild. This is out of scope, but one sentence in
  the plan would keep anyone from thinking it's covered.
- **"The no-Map rule".** Task 3 cites it, but it isn't in this repo's
  CLAUDE.md, and `_textStream` already uses three `Map`s. Fine to follow;
  just don't let the implementer go looking for it.
- **Return type.** `ContentBlockParam` covers the request side. The stored
  blocks are response blocks (`TextBlock` with `citations: TextCitation[] |
  null`, and so on), so the replayed list needs one cast. Put it in
  `replayAnthropicContent`, not at each call.

## Process

- **CHANGELOG and version.** Your memory notes say not to edit `CHANGELOG.md`
  in a feature PR unless asked; you do it at release time. Also, #89
  (`reasoningSummary`) merged after 0.21.2 with no CHANGELOG entry, so the
  next release has more in it than this change. Unless you wrote that
  constraint into the plan on purpose, drop the CHANGELOG and `package.json`
  edits from Task 4 and mention the minor bump in the PR description. The
  reasoning that a minor bump is needed (a new union member breaks exhaustive
  switches) is right.
- **Task 4 Step 5** covers three repos and two releases. The agency-lang
  bump and the Perry check are separate PRs after a publish; list them as
  follow-ups, not steps of this plan, so the implementer stops at the
  smoltalk PR.

## Summary

| # | Issue | Fix |
|---|---|---|
| 1 | Web search with no thinking gets a record | Require a thinking or redacted_thinking block |
| 2 | `replayReasoning: false` turns the fix off | Don't check `replayRecords` for this format |
| 3 | `chatReasoningFields` stops compiling | Add the case in Task 1; typecheck in Task 1 |
| 4 | A model switch still fails | Match on provider only, or document the gap |
| 5 | A tool call the record lacks is dropped silently | Fall back to the rebuild |
| 6 | `TextPart[]` content always falls back | Compare against the rebuild's join |
| 7 | Streamed `citations` start out undefined | Create the array; add text and redacted_thinking to the test |
| 8 | Live test covers one path and may always skip | Test both paths; report runs and skips; test the handoff case |

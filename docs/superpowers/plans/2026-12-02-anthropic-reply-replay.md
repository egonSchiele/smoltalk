# Anthropic replies with hosted web search go back unchanged — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Anthropic reply that mixes thinking with a hosted web search (or holds a `redacted_thinking` block) goes back to the API exactly as it came, so the next request in a tool loop is not refused with `thinking or redacted_thinking blocks in the latest assistant message cannot be modified`.

**Architecture:** Today the Anthropic client keeps only `thinking`, `text` and `tool_use` from a reply, and `AssistantMessage.toAnthropicMessage` rebuilds it as `[thinking…, text, tool_use…]`. A reply such as `[thinking, server_tool_use, web_search_tool_result, thinking, tool_use]` comes back as `[thinking, thinking, tool_use]`, and the API refuses it. The fix keeps the reply's whole content list, in order, as a new `ReasoningRecord` format, `anthropicContent`, but only for replies that have thinking and that the rebuild gets wrong. `toAnthropicMessage` sends that list when the target's provider matches. It matches the way thinking blocks do: by provider only, and even with `replayReasoning: false`, because the list carries thinking blocks the API requires. Otherwise it rebuilds as today. A reasoning record already travels through agency-lang into saved chats (`buildReplyMessage` in agency-lang's `lib/runtime/utils.ts` passes `completion.reasoningRecord` through smoltalk's `ReasoningRecordSchema`), so agency-lang needs only a dependency bump.

**Tech Stack:** TypeScript, zod, vitest, `@anthropic-ai/sdk`.

**Spec:** None. The diagnosis is in the Perry chat log, trace `Nq6mrf5pcPwER7VzjJMjR` in `~/.agency-agent/perry-log.jsonl` (request `req_011Che6bkAnJjJqeutquUui6`): one Opus 5.5 reply ran four web searches, had two thinking blocks, and called `fetchMarkdown`; the next request failed at `messages.13.content.1`. Review: `/Users/adityabhargava/smoltalk/docs/superpowers/plans/2026-12-02-anthropic-reply-replay-review.md`.

## Global Constraints

- All work is in `packages/smoltalk/` of `~/smoltalk`, on a branch in a worktree, never on `main`.
- A reply with no `thinking` or `redacted_thinking` block never gets a record. A reply whose thinking blocks all come first, followed only by `text` and `tool_use`, gets none either. Both are stored and sent exactly as today.
- Other providers' messages, and messages saved before this change, are sent exactly as today.
- No change to `PromptResult`'s shape or to `AssistantMessage`'s constructor: the new data is a `ReasoningRecord`.
- `thinkingBlocks` on the result and the message stay filled as today (logs and UIs read them).
- A client with no provider (`replayTarget` is `undefined`, e.g. `new SmolAnthropic({ model })` built by hand) makes no record and does not get the fix, the same as `reasoningFromParts`.
- No edits to `CHANGELOG.md` or the version. The PR description says the next release must be a minor bump (0.22.0): `ReasoningFormat` is exported, and a new member breaks a caller's exhaustive `switch`.

## Out of scope

- A `pause_turn` reply with no thinking still goes back through the rebuild. A paused reply that has thinking gets a record and goes back whole.
- The agency-lang bump and the Perry bump: see Follow-ups. This plan stops at the smoltalk PR.

## Review Focus

1. **Agency removes a handoff's `tool_use` from a message.** The replayed list drops a `tool_use` whose id the message no longer has and keeps every other block in place. (Task 2 test; the live test in Task 4 checks that the API accepts the result, which ends in a thinking block.)
2. **Building a request never changes the stored record.** `applyCacheBreakpoints` adds `cache_control` to blocks, and agency-lang's `deepFreeze` recurses into the record. Replay returns copies. (Task 2 test.)
3. **The message no longer matches the record.** Its text was edited, or it has a tool call the record lacks. Replay falls back to the rebuild and logs why at debug level. (Task 2 tests.)
4. **A chat switches model, or turns `replayReasoning` off.** The list still goes to any model of the same provider. (Task 2 tests; the live test sends it to a second Claude model.)
5. **Streaming and non-streaming give the same record** for the same reply, including `input_json_delta` input, `citations_delta` on text, and a `redacted_thinking` block. (Task 3 test; the live test runs both paths.)

---

### Task 1: Keep the reply's content when the rebuild would get it wrong (non-streaming)

**Files:**
- Create: `packages/smoltalk/lib/util/anthropicReplay.ts`
- Create: `packages/smoltalk/lib/util/anthropicReplay.test.ts`
- Modify: `packages/smoltalk/lib/types.ts` (`ReasoningFormat`, `ReasoningRecord`, `ReasoningRecordSchema`)
- Modify: `packages/smoltalk/lib/util/reasoning.ts` (`chatReasoningFields`)
- Modify: `packages/smoltalk/lib/clients/anthropic.ts` (`_textSync`)
- Test: `packages/smoltalk/lib/clients/anthropic.test.ts`

**Interfaces:**
- Produces:
  - `ReasoningFormat` gains `"anthropicContent"`; `ReasoningRecord` gains `anthropicContent?: unknown[]` (the reply's content blocks, in order, as the API sent them); the schema gains the enum value and `anthropicContent: z.array(z.unknown()).optional()`.
  - `rebuildLosesOrder(content: { type: string }[]): boolean`. It is true when the reply has a `redacted_thinking` block. When the reply has no `thinking` block it is false. Otherwise it is true when a block's type is anything but `thinking`, `text` or `tool_use`, or when a `thinking` block comes after a block of another type.
  - `anthropicContentRecord(content: { type: string }[], target: ReplayTarget | undefined): ReasoningRecord | undefined`. With no target, or when `rebuildLosesOrder` is false, it returns `undefined`. Otherwise it returns `{ provider: target.provider, model: target.model, text: "", format: "anthropicContent", anthropicContent: structuredClone(content) }`.

- [ ] **Step 1: Write the failing tests** in `anthropicReplay.test.ts`:
  - `rebuildLosesOrder` is true for `[thinking, server_tool_use, web_search_tool_result, thinking, tool_use]`, `[redacted_thinking, tool_use]`, `[thinking, server_tool_use, web_search_tool_result, text]` and `[thinking, text, thinking, tool_use]`. It is false for `[server_tool_use, web_search_tool_result, text]`, `[thinking, thinking, text, tool_use]` and `[text]`.
  - `anthropicContentRecord` returns `undefined` for `[thinking, tool_use]` and for any content with an `undefined` target. For the web search reply it returns a record whose `anthropicContent` deep-equals the input but is not the same array.
  - `ReasoningRecordSchema.safeParse` accepts the record.
  - In `anthropic.test.ts` (new `describe("replies the rebuild would reorder")`): `_textSync` with `(client as any).client = { messages: { create: async () => response } }`. `response.content` is the web search reply in the API's exact shape (text blocks carry `citations: [...]` or `citations: null`), with `stop_reason: "tool_use"`. The client is built with `provider: "anthropic"`. It returns `reasoningRecord.format === "anthropicContent"`, `anthropicContent` deep-equal to `response.content`, and still both `thinkingBlocks`. A reply of `[thinking, tool_use]` and a reply of `[server_tool_use, web_search_tool_result, text]` return no `reasoningRecord`.
- [ ] **Step 2: Run** `pnpm --filter smoltalk exec vitest run lib/util/anthropicReplay.test.ts lib/clients/anthropic.test.ts`. Expect failures: the module and the format don't exist yet.
- [ ] **Step 3: Implement.** Make the type changes and write `anthropicReplay.ts`. In `chatReasoningFields`, make `"anthropicContent"` share the `"responsesItems"` case, which returns `{}`: neither is a chat field. In `_textSync`, set `result.reasoningRecord` from `anthropicContentRecord(response.content, this.replayTarget(config))` when it is defined.
- [ ] **Step 4: Run the same command, then `pnpm --filter smoltalk typecheck`.** Expect both to pass.
- [ ] **Step 5: Commit**: `Anthropic: keep a reply's content when thinking is mixed with hosted tools`.

### Task 2: Send the kept content back

**Files:**
- Modify: `packages/smoltalk/lib/util/anthropicReplay.ts`
- Modify: `packages/smoltalk/lib/classes/message/AssistantMessage.ts` (`toAnthropicMessage`)
- Test: `packages/smoltalk/lib/classes/message/message.test.ts` (new `describe("toAnthropicMessage with an anthropicContent record")`)

**Interfaces:**
- Consumes: `ReasoningRecord.anthropicContent` from Task 1.
- Produces: `replayAnthropicContent({ record, target, toolCalls, text }: { record: ReasoningRecord; target: ReplayTarget | undefined; toolCalls: ToolCall[]; text: string }): { blocks: ContentBlockParam[] } | { fallback: string }`.
  - It returns `{ fallback }`, with the reason, in any of these cases:
    - the record is not `anthropicContent` or has no list;
    - `target` is undefined, or its `provider` differs from the record's. Model and `replayRecords` are not checked.
    - a `toolCalls` id has no `tool_use` block in the list;
    - the joined `text` of the list's text blocks differs from `text`.
  - Otherwise it returns a fresh copy of the list. A `tool_use` block stays only if its id is among `toolCalls`, and its `input` comes from that `ToolCall`'s arguments. Every other block is unchanged and stays in place. The one cast from response blocks to `ContentBlockParam[]` is made here.
  - `text` is the rebuild's own join: the string, or the `TextPart[]` texts joined, or `""` for null. It is never `this.content`, which JSON-encodes a `TextPart[]`.

- [ ] **Step 1: Write the failing tests.** Each builds a message from the Task 1 web search reply (`assistantMessage(null, { toolCalls: [fetchMarkdown call], thinkingBlocks, reasoning: record })`) and uses a target `{ provider: "anthropic", model: <record's model>, replayRecords: true }`.
  - The bug: `toAnthropicMessage(target).content` deep-equals the reply's content, with block types in the order `thinking, server_tool_use, web_search_tool_result, thinking, tool_use`.
  - Review Focus 1: the same message with `toolCalls: []` gives the same list minus the `tool_use` block.
  - Review Focus 2: call `toAnthropicMessage` twice and add `cache_control` to the first result's last block. The second result and `record.anthropicContent` don't get it. A message whose record is deeply frozen converts without throwing.
  - Review Focus 3, part 1: `message.content = "edited"` gives today's rebuild (thinking blocks first, then text, then tool_use).
  - Review Focus 3, part 2: a message with an extra tool call the record lacks gives today's rebuild.
  - Review Focus 4: a target with another model of the same provider sends the list, and so does a target with `replayRecords: false`. A target with another provider gives today's rebuild.
  - A reply with a text block, stored with `TextPart[]` content whose texts join to the same text, sends the list.
  - `AssistantMessage.fromJSON(message.toJSON())` converts the same as the original.
- [ ] **Step 2: Run** `pnpm --filter smoltalk exec vitest run lib/classes/message/message.test.ts`. Expect the new tests to fail.
- [ ] **Step 3: Implement.** Write `replayAnthropicContent`. At the top of `toAnthropicMessage`, when `this._reasoning?.format === "anthropicContent"`, call it without going through `replayableReasoning`. Return `{ role: "assistant", content: blocks }` on success. On `fallback`, log the reason with `getLogger().debug` and run the existing code unchanged. Widen the return type to admit `ContentBlockParam[]`.
- [ ] **Step 4: Run the same command, then `pnpm --filter smoltalk typecheck`.** Expect both to pass.
- [ ] **Step 5: Commit**: `Anthropic: send a kept reply back unchanged`.

### Task 3: The same record from a streamed reply

**Files:**
- Modify: `packages/smoltalk/lib/util/anthropicReplay.ts`
- Modify: `packages/smoltalk/lib/clients/anthropic.ts` (`_textStream`: the event loop and the `done` result)
- Test: `packages/smoltalk/lib/clients/anthropic.webSearchStream.test.ts`

**Interfaces:**
- Consumes: `anthropicContentRecord` from Task 1.
- Produces: `type StreamedBlocks = Record<number, StreamedBlock>`, plus two functions:
  - `addStreamEvent(blocks: StreamedBlocks, event: unknown): void` handles these events:
    - `content_block_start`: copy the block. `web_search_tool_result` and `redacted_thinking` blocks arrive whole here.
    - `text_delta`: append to `text`.
    - `thinking_delta`: append to `thinking`.
    - `signature_delta`: set `signature`.
    - `input_json_delta`: collect the pieces.
    - `citations_delta`: push the `citation` onto `citations`, creating the array when the start block had none.
  - `finishedBlocks(blocks: StreamedBlocks): { type: string }[]` returns the blocks in index order. It parses each `input` from its collected JSON; an empty string gives `{}`.

- [ ] **Step 1: Write the failing test.** A fake stream yields, as events: a thinking block (`thinking_delta` + `signature_delta`), a `server_tool_use` with split `input_json_delta`, a whole `web_search_tool_result`, a second thinking block, a text block started as `{ type: "text", text: "" }` with a `text_delta` and a `citations_delta`, a whole `redacted_thinking` block, and a `tool_use` with `input_json_delta`. The `done` result's `reasoningRecord.anthropicContent` must deep-equal the content `_textSync` keeps for the same reply written in the API's shape. The existing `fakeWebSearchStream` (no thinking) still gives no `reasoningRecord`.
- [ ] **Step 2: Run** `pnpm --filter smoltalk exec vitest run lib/clients/anthropic.webSearchStream.test.ts`. Expect it to fail.
- [ ] **Step 3: Implement.** Write `addStreamEvent` and `finishedBlocks`, and call `addStreamEvent` for every event in `_textStream`. Set the `done` result's `reasoningRecord` from `anthropicContentRecord(finishedBlocks(blocks), this.replayTarget(config))`. Leave the existing per-type maps that drive the live chunks as they are.
- [ ] **Step 4: Run the same command, then `pnpm --filter smoltalk typecheck`.** Expect both to pass.
- [ ] **Step 5: Commit**: `Anthropic: keep a streamed reply's content too`.

### Task 4: Live check and docs

**Files:**
- Modify: `packages/smoltalk/lib/clients/anthropic.live.test.ts`
- Modify: `CLAUDE.md` ("Reasoning sent back to the model")

- [ ] **Step 1: Add a live test, `hosted web search with thinking goes back`.** Set it up with `hostedTools: ["web_search"]`, thinking on, `claude-opus-5-5`, and one client tool `lookup(url)`. Use a system prompt asking the model to think after each search and then call `lookup`. Run it once through `textSync` and once through `textStream`. Each run:
  - logs the first reply's block types in order;
  - skips, saying why, unless the reply's record is `anthropicContent` and it has a `tool_use`;
  - answers the `tool_use` with a `toolMessage` and asserts that the second request succeeds;
  - sends the same history with the tool call removed from the message (the handoff case) and asserts that request succeeds;
  - sends the first history to `claude-sonnet-5-5` and asserts it succeeds (the model switch).
- [ ] **Step 2: Run** `ANTHROPIC_API_KEY=… pnpm --filter smoltalk exec vitest run lib/clients/anthropic.live.test.ts -t "hosted web search"`, with the user's go-ahead to spend on the key. Expect it to pass. Report the logged block order and, for each path, whether it ran or skipped. A skip on both paths means nothing was checked: change the prompt and run again.
- [ ] **Step 3: Docs.** Add a row to the table: `| Anthropic replies with thinking mixed with hosted tool blocks, or redacted thinking | anthropicContent | the reply's content list, unchanged (tool_use blocks the message no longer has are dropped) |`. Add one paragraph saying four things:
  - these replies keep both the record and `thinkingBlocks`;
  - the record matches by provider only and still goes back with `replayReasoning: false`, like thinking blocks;
  - the list holds each search result's `encrypted_content`, so a reply with several searches can add tens of KB to a saved message;
  - a client with no provider makes no record.
- [ ] **Step 4: Run** `pnpm --filter smoltalk test` and `pnpm --filter smoltalk typecheck`. Expect both to pass.
- [ ] **Step 5: Commit, push and open the PR.** The PR description notes that the next release must be a minor bump (0.22.0) and why. Stop here.

## Follow-ups (separate PRs, after smoltalk 0.22.0 is published)

- agency-lang: bump `smoltalk` to `0.22.0` in `packages/agency-lang/package.json`. No code change.
- Perry, after that agency-lang release: bump `agency-lang`, run the core fingerprint test, and do the hand check. Ask the research agent a question that makes it search the web and then fetch a page.

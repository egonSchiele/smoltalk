/**
 * Real-API smoke tests for the OpenAI Responses provider.
 * Runs only with OPENAI_API_KEY set, via `pnpm test:live`.
 */
import { env } from "#platform";
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { text, textStream } from "../functions.js";
import { assistantMessage, systemMessage, toolMessage, userMessage } from "../classes/message/index.js";
import type { Message } from "../classes/message/index.js";
import type { PromptResult } from "../types.js";
import { liveProviderSuite } from "./liveTestHelpers.js";

liveProviderSuite({
  name: "OpenAI Responses",
  envKey: "OPENAI_API_KEY",
  model: "gpt-5.4-mini",
  provider: "openai-responses",
  strictResponseFormat: true,
});

// A two-request tool loop with a reasoning model. The first reply carries
// an encrypted reasoning item with its function call. The second request
// sends that item back, with its id and encrypted_content, and must be
// accepted. smoltalk sets no `store`, so OpenAI's default applies.
const haveKey = Boolean(env("OPENAI_API_KEY"));
describe.runIf(haveKey)("OpenAI Responses - reasoning sent back", () => {
  // gpt-5.4-mini defaults to reasoning effort "none", and at "low" it often
  // skips reasoning on a question this easy, so these ask for "medium".
  it("accepts a reasoning item sent back with its function call", { timeout: 120_000 }, async () => {
    const base = { model: "gpt-5.4-mini", provider: "openai-responses", maxTokens: 4000, reasoningEffort: "medium" as const };
    const addTool = {
      name: "add",
      description: "Adds two integers.",
      schema: z.object({ a: z.number(), b: z.number() }),
    };
    const first = await text({
      ...base,
      messages: [userMessage("Use the add tool to add 3 and 4, then say the result.")],
      tools: [addTool],
    });
    expect(first.success).toBe(true);
    if (!first.success) return;
    expect(first.value.reasoningRecord?.format).toBe("responsesItems");
    const call = first.value.toolCalls[0];
    const second = await text({
      ...base,
      messages: [
        userMessage("Use the add tool to add 3 and 4, then say the result."),
        assistantMessage(null, {
          toolCalls: first.value.toolCalls,
          reasoning: first.value.reasoningRecord,
        }),
        toolMessage("7", { tool_call_id: call.id, name: call.name }),
      ],
      tools: [addTool],
    });
    expect(second.success).toBe(true);
  });

  it("accepts a reasoning item sent back before a text reply, on the next user turn", { timeout: 120_000 }, async () => {
    const base = { model: "gpt-5.4-mini", provider: "openai-responses", maxTokens: 4000, reasoningEffort: "medium" as const };
    const question = userMessage("In one short sentence, why is the sky blue?");
    const first = await text({ ...base, messages: [question] });
    expect(first.success).toBe(true);
    if (!first.success) return;
    expect(first.value.reasoningRecord?.responsesItems?.[0]?.followedBy).toBe("message");
    const second = await text({
      ...base,
      messages: [
        question,
        assistantMessage(first.value.output, { reasoning: first.value.reasoningRecord }),
        userMessage("Now say it in five words."),
      ],
    });
    expect(second.success).toBe(true);
  });
});

// OpenAI does not always send a summary when asked. For this exact request
// it sent an empty one in 2 of 8 tries (checked 2026-12-02), and gpt-5-mini
// sent none for a one-line riddle. So the test tries up to three times and
// needs one summary: three empty replies in a row should happen about 1.6%
// of the time. Without the option OpenAI sends no summary at all, so this
// fails if smoltalk stops asking for one.
describe.runIf(haveKey)("OpenAI Responses - reasoning summary", () => {
  it("returns a summary in reasoning", { timeout: 360_000 }, async () => {
    let reasoning = "";
    for (let attempt = 0; attempt < 3 && reasoning === ""; attempt++) {
      const result = await text({
        model: "gpt-5.5",
        provider: "openai-responses",
        reasoningEffort: "high",
        reasoningSummary: true,
        messages: [
          userMessage(
            "Three friends split a bill. Ana pays twice what Ben pays, and Cal pays $6 more than Ben. " +
              "The bill is $46. How much does each pay? Answer with the three amounts only.",
          ),
        ],
      });
      if (!result.success) {
        throw new Error(result.error);
      }
      reasoning = result.value.reasoning ?? "";
    }
    expect(reasoning).not.toBe("");
  });
});

// A model can write a note before each hosted web search, in the same reply
// as its answer. This one fails if the model wrote no note: a reply without
// one shows nothing.
describe.runIf(haveKey)("OpenAI Responses - progress notes", () => {
  it("keeps notes between web searches out of a JSON answer", { timeout: 120_000 }, async () => {
    let streamedNotes = "";
    let result: PromptResult | undefined;
    for await (const chunk of textStream({
      model: "gpt-5.4-mini",
      provider: "openai-responses",
      maxTokens: 4000,
      reasoningEffort: "low",
      hostedTools: ["web_search"],
      responseFormat: z.object({ response: z.string() }),
      messages: [
        userMessage(
          "Before every web search, first write one short sentence to the user saying what you are about to look up. Then search. Do at least two separate searches. Question: what is the latest Node.js LTS version, and separately, what is the latest Python version?",
        ),
      ],
    })) {
      if (chunk.type === "commentary") {
        streamedNotes += chunk.text;
      }
      if (chunk.type === "done") {
        result = chunk.result;
      }
    }
    const notes = result?.commentary ?? [];
    expect(notes.length, "the model wrote no note, so this run shows nothing").toBeGreaterThan(0);
    expect(streamedNotes).toBe(notes.join(""));
    expect(typeof JSON.parse(result?.output ?? "").response).toBe("string");
  });
});

// Labels go back on every assistant message that came with one, also after
// the chat moves to a model that gives none. Both must accept them.
describe.runIf(haveKey)("OpenAI Responses - notes sent back", () => {
  it.each(["gpt-5.4-mini", "gpt-4.1-mini"])("%s accepts labeled messages", { timeout: 60_000 }, async (model) => {
    const result = await text({
      model,
      provider: "openai-responses",
      maxTokens: 200,
      messages: [
        userMessage("What is the Node.js LTS version?"),
        assistantMessage("It is 26.", {
          commentary: ["I'm checking the release page."],
          phase: "final_answer",
        }),
        userMessage("Say only the number again."),
      ],
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.output).toContain("26");
  });
});

// The model must be told of its own web searches, or it searches again. With
// the searches left out it answers the last question with a query it made up.
// It skipped the search in at least 3 of 23 tries (checked 2026-12-17), so the test
// asks up to four times.
describe.runIf(haveKey)("OpenAI Responses - web searches sent back", () => {
  const base = {
    provider: "openai-responses",
    maxTokens: 4000,
    hostedTools: ["web_search"],
  };
  const question = userMessage(
    "First write one short sentence saying what you will look up. Then search the web for the latest Node.js LTS version and answer.",
  );
  const followUp = userMessage(
    "Do not search again. Which exact query did you search the web for? Reply with one query only, copied exactly.",
  );
  const queriesIn = (result: PromptResult): string[] =>
    (result.reasoningRecord?.responsesOutput ?? []).flatMap((item: any) => item.action?.queries ?? item.action?.query ?? []);

  it("tells the same model, and another one, what it searched for", { timeout: 180_000 }, async () => {
    let result: PromptResult | undefined;
    let queries: string[] = [];
    for (let attempt = 0; attempt < 4 && queries.length === 0; attempt++) {
      const first = await text({ ...base, model: "gpt-5.4-mini", reasoningEffort: "medium", messages: [question] });
      if (!first.success) throw new Error(first.error);
      result = first.value;
      queries = queriesIn(result);
    }
    if (result === undefined || queries.length === 0) {
      throw new Error("the model never searched, so this run shows nothing");
    }
    const reply = assistantMessage(result.output, {
      reasoning: result.reasoningRecord,
      commentary: result.commentary,
      phase: result.phase,
    });
    for (const model of ["gpt-5.4-mini", "gpt-4.1-mini"]) {
      const second = await text({ ...base, model, messages: [question, reply, followUp] });
      if (!second.success) throw new Error(`${model}: ${second.error}`);
      const said = second.value.output ?? "";
      expect(queries.some((query) => said.includes(query)), `${model} said ${said}, not one of ${queries}`).toBe(true);
    }
  });
});

// Perry pushes a system message that changes on every turn. The messages that
// open the chat must still come from the cache.
describe.runIf(Boolean(env("OPENAI_API_KEY"))).concurrent("OpenAI Responses - cached system messages", () => {
  it.each(["gpt-6.2-sol", "gpt-5.6-sol"])("%s", { timeout: 90_000 }, async (model) => {
    const rules = Array.from({ length: 120 }, (_, i) => `Rule ${i}: when case ${i} comes up, say so plainly.`);
    // A new chat every run, so an earlier run's cache cannot pass the test.
    const opening = systemMessage(`Chat ${Date.now()}.\n${rules.join("\n")}`);
    const history: Message[] = [];
    let cached = 0;
    for (const turn of [1, 2, 3]) {
      const question = userMessage(`Say the number ${turn}.`);
      const note = systemMessage(`Background job ${turn * 7} is running.`);
      const result = await text({
        model,
        provider: "openai-responses",
        maxTokens: 300,
        reasoningEffort: "low",
        messages: [opening, ...history, ...(turn > 1 ? [note] : []), question],
      });
      if (!result.success) throw new Error(result.error);
      cached = result.value.usage?.cachedInputTokens ?? 0;
      history.push(question, assistantMessage(result.value.output, { reasoning: result.value.reasoningRecord }));
    }
    expect(cached).toBeGreaterThan(1000);
  });
});

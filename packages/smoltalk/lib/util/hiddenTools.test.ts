import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  anthropicSupportsToolSwitch,
  changeForDeclared,
  combineToolChanges,
  planTools,
  supportsHiddenTools,
} from "./hiddenTools.js";

const tool = (name: string) => ({ name, description: name, schema: z.object({}) });

describe("anthropicSupportsToolSwitch", () => {
  it.each([
    "claude-fable-5",
    "claude-fable-5-1",
    "claude-fable-5-2",
    "claude-mythos-5",
    "claude-mythos-5-2",
    "claude-opus-4-8",
    "claude-opus-5",
    "claude-opus-5-5",
    "claude-opus-5-6",
    "claude-sonnet-5-5",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-haiku-5-5-20261101",
  ])("allows %s", (model) => {
    expect(anthropicSupportsToolSwitch(model)).toBe(true);
  });

  it.each(["claude-sonnet-5", "claude-opus-4-7", "claude-haiku-4-5", "claude-opus-5-5-preview", "gpt-5.4"])(
    "refuses %s",
    (model) => {
      expect(anthropicSupportsToolSwitch(model)).toBe(false);
    },
  );
});

describe("supportsHiddenTools", () => {
  it("is true for an Anthropic model that can switch", () => {
    expect(supportsHiddenTools({ model: "claude-haiku-5-5" })).toBe(true);
  });

  it("is false for Sonnet 5", () => {
    expect(supportsHiddenTools({ model: "claude-sonnet-5" })).toBe(false);
  });

  it("is false when the same model goes through another provider", () => {
    expect(supportsHiddenTools({ model: "claude-haiku-5-5", provider: "openrouter" })).toBe(false);
  });

  it("is false for a model it cannot resolve", () => {
    expect(supportsHiddenTools({ model: "no-such-model" })).toBe(false);
  });
});

describe("planTools", () => {
  const read = tool("read");
  const runOn = tool("runOn");
  const startMachine = tool("startMachine");

  it("is plain with no catalog", () => {
    expect(planTools({ tools: [read] }, true)).toEqual({ mode: "plain" });
    expect(planTools({ tools: [read], hiddenTools: [] }, true)).toEqual({ mode: "plain" });
  });

  it("is plain when the model cannot switch", () => {
    expect(planTools({ tools: [read], hiddenTools: [runOn] }, false)).toEqual({ mode: "plain" });
  });

  it("is plain when every offered tool is in the catalog", () => {
    expect(planTools({ tools: [runOn], hiddenTools: [runOn, startMachine] }, true)).toEqual({
      mode: "plain",
    });
    expect(planTools({ tools: [], hiddenTools: [runOn] }, true)).toEqual({ mode: "plain" });
  });

  it("puts offered tools outside the catalog at the front, and hides the whole catalog", () => {
    const plan = planTools({ tools: [read, runOn], hiddenTools: [startMachine, runOn] }, true);
    expect(plan).toEqual({ mode: "hidden", front: [read], hidden: [startMachine, runOn] });
  });
});

describe("changeForDeclared", () => {
  it("drops names the request does not declare", () => {
    expect(changeForDeclared({ added: ["a", "b"], removed: ["c"] }, ["a", "c"])).toEqual({
      added: ["a"],
      removed: ["c"],
    });
  });

  it("is null when nothing is left", () => {
    expect(changeForDeclared({ added: ["a"], removed: [] }, ["b"])).toBeNull();
  });
});

describe("combineToolChanges", () => {
  it("keeps a single change as it is", () => {
    expect(combineToolChanges([{ added: ["a"], removed: ["b"] }])).toEqual({
      added: ["a"],
      removed: ["b"],
    });
  });

  it("cancels a switch on followed by a switch off", () => {
    expect(
      combineToolChanges([
        { added: ["runOn"], removed: [] },
        { added: ["listIssues"], removed: ["runOn"] },
      ]),
    ).toEqual({ added: ["listIssues"], removed: [] });
  });

  it("cancels a switch off followed by a switch on", () => {
    expect(
      combineToolChanges([
        { added: [], removed: ["a"] },
        { added: ["a"], removed: [] },
      ]),
    ).toBeNull();
  });

  it("is null for no changes", () => {
    expect(combineToolChanges([])).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { supportedEffort } from "./effort.js";

describe("supportedEffort", () => {
  it.each([
    ["max", ["low", "medium", "high", "xhigh", "max"], "max"],
    ["xhigh", ["low", "medium", "high", "max"], "high"],
    ["max", ["low", "medium", "high"], "high"],
    ["low", ["medium", "high", "xhigh"], "medium"],
    ["low", ["high"], "high"],
    ["none", ["low", "medium"], "low"],
    ["minimal", ["none", "low"], "none"],
  ] as const)("%s on a model with %j is %s", (effort, levels, expected) => {
    expect(supportedEffort(effort, { levels })).toBe(expected);
  });

  it.each([undefined, []])("is low, medium or high when the levels are %j", (levels) => {
    expect(supportedEffort("max", { levels })).toBe("high");
    expect(supportedEffort("low", { levels })).toBe("low");
    expect(supportedEffort("none", { levels })).toBe("low");
  });

  it("keeps none for a model that can stop reasoning", () => {
    expect(supportedEffort("none", { levels: ["low", "high"], canDisable: true })).toBe("none");
    expect(supportedEffort("none", { canDisable: true })).toBe("none");
  });
});

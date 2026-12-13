import { describe, it, expect } from "vitest";
import { messageFromJSON, toolMessage, userMessage } from "./index.js";

const change = { added: ["runOn"], removed: ["listIssues"] };

describe("toolChange on a message", () => {
  it("round-trips a user message's change through JSON", () => {
    const json = userMessage("start a machine", { toolChange: change }).toJSON();
    expect(json.toolChange).toEqual(change);
    const revived = messageFromJSON(JSON.parse(JSON.stringify(json))) as any;
    expect(revived.toolChange).toEqual(change);
  });

  it("round-trips a tool result's change through JSON", () => {
    const json = toolMessage("done", { tool_call_id: "t1", name: "read", toolChange: change }).toJSON();
    expect(json.toolChange).toEqual(change);
    const revived = messageFromJSON(JSON.parse(JSON.stringify(json))) as any;
    expect(revived.toolChange).toEqual(change);
  });

  it("writes no key for a message with no change", () => {
    expect(Object.keys(userMessage("hi").toJSON())).not.toContain("toolChange");
    expect(
      Object.keys(toolMessage("ok", { tool_call_id: "t1", name: "read" }).toJSON()),
    ).not.toContain("toolChange");
    const revived = messageFromJSON(userMessage("hi").toJSON()) as any;
    expect(revived.toolChange).toBeUndefined();
  });
});

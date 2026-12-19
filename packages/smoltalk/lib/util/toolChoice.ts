// Whether the model may, must or must not call a tool, in each provider's
// form.

import type { SmolConfig } from "../types.js";
import type { TextModel } from "../models.js";

/** `auto` lets the model decide, `none` rules tools out, `required` makes it
 *  call one, and `{ tool }` makes it call that one. */
export type ToolChoice = "auto" | "none" | "required" | { tool: string };

export function isForced(choice: ToolChoice | undefined): boolean {
  return choice === "required" || typeof choice === "object";
}

/** The choice for a model that is calling tools in a loop. A forced call would
 *  keep the loop going, and may name the tool that was just removed. */
export function unforced(choice: ToolChoice | undefined): ToolChoice | undefined {
  return isForced(choice) ? undefined : choice;
}

/** Why a call's `toolChoice` cannot be sent, or undefined when it can. */
export function toolChoiceProblem(
  config: SmolConfig,
  model: TextModel | undefined,
): string | undefined {
  const { toolChoice, tools = [], hiddenTools = [] } = config;
  if (!isForced(toolChoice)) {
    return undefined;
  }
  if (typeof toolChoice === "object") {
    const names = [...tools, ...hiddenTools].map((tool) => tool.name);
    if (!names.includes(toolChoice.tool)) {
      return `toolChoice names "${toolChoice.tool}", which is not one of the call's tools.`;
    }
  } else if (tools.length === 0) {
    return "toolChoice is \"required\", but the call has no tools.";
  }
  if (model?.forcedToolUse === false) {
    return `${model.modelName} cannot be made to call a tool. Use toolChoice "auto" and ask for the call in the prompt.`;
  }
  return undefined;
}

export function chatToolChoice(choice: ToolChoice) {
  return typeof choice === "object"
    ? { type: "function" as const, function: { name: choice.tool } }
    : choice;
}

export function responsesToolChoice(choice: ToolChoice) {
  return typeof choice === "object" ? { type: "function" as const, name: choice.tool } : choice;
}

export function anthropicToolChoice(choice: ToolChoice) {
  if (typeof choice === "object") {
    return { type: "tool" as const, name: choice.tool };
  }
  return { type: choice === "required" ? ("any" as const) : choice };
}

const GOOGLE_MODES = { auto: "AUTO", none: "NONE", required: "ANY" } as const;

export function googleToolChoice(choice: ToolChoice): {
  mode: string;
  allowedFunctionNames?: string[];
} {
  return typeof choice === "object"
    ? { mode: GOOGLE_MODES.required, allowedFunctionNames: [choice.tool] }
    : { mode: GOOGLE_MODES[choice] };
}

import type { SmolConfig, ToolSpec } from "../types.js";
import type { ToolChange } from "../classes/message/toolChange.js";
import { resolveProvider } from "./provider.js";
import { getLogger } from "./logger.js";

/**
 * Hidden tools: tools sent with a request that the model cannot see or call
 * until a message switches them on. Only Anthropic has a message that
 * switches a tool on, so only its client reads `hiddenTools` and
 * `toolChange`. Every other client sends `tools` as usual.
 */

/** The Anthropic models that accept a `tool_addition` or `tool_removal`
 *  message (beta `mid-conversation-tool-changes-2026-07-01`): Fable and
 *  Mythos 5 to 5.2, Opus 4.8, 5, 5.5 and 5.6, Sonnet 5.5 and 5.6, and Haiku
 *  5.5. Sonnet 5 does not. A name this does not know is refused: a wrong "yes" is a 400 on
 *  every request, and a wrong "no" is one cache miss. A dated snapshot name
 *  (`claude-haiku-5-5-20261101`) counts as its family. */
export function anthropicSupportsToolSwitch(model: string): boolean {
  return /^claude-(?:fable-5(?:-[12])?|mythos-5(?:-[12])?|opus-4-8|opus-5(?:-[56])?|sonnet-5-[56]|haiku-5-5)(?:-\d{8})?$/.test(
    model,
  );
}

/** True when a request with this config can hide tools and switch them. It
 *  reads the provider and the model the way a request does, so a caller does
 *  not work them out itself. */
export function supportsHiddenTools(
  config: Partial<Pick<SmolConfig, "model" | "provider" | "modelData">>,
): boolean {
  if (!config.model) {
    return false;
  }
  let provider: string;
  try {
    provider = resolveProvider(config.model, config.provider, config.modelData);
  } catch (error) {
    getLogger().debug(
      `supportsHiddenTools: no provider for ${config.model}, so no hidden tools:`,
      error,
    );
    return false;
  }
  return provider === "anthropic" && anthropicSupportsToolSwitch(config.model);
}

/** Send `tools` as usual and ignore every `toolChange`. */
export type PlainToolPlan = { mode: "plain" };

/** Send `front` as ordinary tools and the whole catalog as hidden tools. */
export type HiddenToolPlan = { mode: "hidden"; front: ToolSpec[]; hidden: ToolSpec[] };

/** How to send this request's tools. `plain` when there is no catalog, when
 *  the model cannot switch tools, or when every offered tool is in the
 *  catalog: Anthropic refuses a request whose tools are all hidden. */
export function planTools(
  config: Pick<SmolConfig, "tools" | "hiddenTools">,
  canSwitch: boolean,
): PlainToolPlan | HiddenToolPlan {
  const catalog = config.hiddenTools ?? [];
  if (catalog.length === 0 || !canSwitch) {
    return { mode: "plain" };
  }
  const hiddenNames = catalog.map((tool) => tool.name);
  const front = (config.tools ?? []).filter((tool) => !hiddenNames.includes(tool.name));
  if (front.length === 0) {
    return { mode: "plain" };
  }
  return { mode: "hidden", front, hidden: catalog };
}

/** The change with every name outside `declared` taken out, or null when
 *  nothing is left. Anthropic answers a switch that names a tool the request
 *  does not declare with a 400. */
export function changeForDeclared(change: ToolChange, declared: string[]): ToolChange | null {
  const added = change.added.filter((name) => declared.includes(name));
  const removed = change.removed.filter((name) => declared.includes(name));
  if (added.length === 0 && removed.length === 0) {
    return null;
  }
  return { added, removed };
}

/** The net effect of applying `changes` in order, or null when they cancel
 *  out. A name switched on and then off is left out of both lists. */
export function combineToolChanges(changes: ToolChange[]): ToolChange | null {
  // For each name: whether it was on before the first change that names it
  // (the opposite of what that change sets), and whether it is on after the
  // last one.
  const order: string[] = [];
  const wasOn: Record<string, boolean> = {};
  const isOn: Record<string, boolean> = {};
  for (const change of changes) {
    for (const [names, on] of [
      [change.added, true],
      [change.removed, false],
    ] as const) {
      for (const name of names) {
        if (!order.includes(name)) {
          order.push(name);
          wasOn[name] = !on;
        }
        isOn[name] = on;
      }
    }
  }
  const added = order.filter((name) => isOn[name] && !wasOn[name]);
  const removed = order.filter((name) => !isOn[name] && wasOn[name]);
  if (added.length === 0 && removed.length === 0) {
    return null;
  }
  return { added, removed };
}

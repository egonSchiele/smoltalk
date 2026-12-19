/** How hard a model reasons, from least to most. `none` turns it off. */
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ReasoningEffort = (typeof EFFORTS)[number];

/** The levels every provider that takes an effort has, which are all a model
 *  gets when its own are not known. */
const COMMON: readonly ReasoningEffort[] = ["low", "medium", "high"];

/** What the registry says about a model's reasoning. */
type ReasoningFacts = { levels?: readonly string[]; canDisable?: boolean };

function rank(effort: string): number {
  return (EFFORTS as readonly string[]).indexOf(effort);
}

/**
 * The level to send for `effort`: the same one when the model has it, else
 * its nearest, and the lower of two as near. A model whose levels are not
 * known gets `low`, `medium` or `high`.
 *
 * `none` stays `none` for a model that can stop reasoning, whether or not it
 * lists it as a level: the client knows how its provider turns it off.
 */
export function supportedEffort(
  effort: ReasoningEffort,
  { levels = [], canDisable = false }: ReasoningFacts = {},
): ReasoningEffort {
  if (effort === "none" && canDisable) {
    return effort;
  }
  const listed = levels.filter((level) => rank(level) !== -1) as ReasoningEffort[];
  const known = listed.length > 0 ? listed : COMMON;
  const distance = (level: ReasoningEffort) => Math.abs(rank(level) - rank(effort));
  return [...known].sort((a, b) => distance(a) - distance(b) || rank(a) - rank(b))[0];
}

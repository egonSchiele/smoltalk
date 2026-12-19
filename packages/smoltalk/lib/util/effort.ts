/** How hard a model reasons, from least to most. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export type ReasoningEffort = (typeof EFFORTS)[number];

/** The highest level sent to a model whose levels are not known. Every
 *  provider that takes an effort takes this one. */
const HIGHEST_COMMON: ReasoningEffort = "high";

function rank(effort: string): number {
  return (EFFORTS as readonly string[]).indexOf(effort);
}

/**
 * The level to send for `effort` to a model that accepts `levels`: the same
 * one when the model has it, else its nearest, and the lower of two as near.
 * With no levels known, at most `high`.
 */
export function supportedEffort(
  effort: ReasoningEffort,
  levels: readonly string[] | undefined,
): ReasoningEffort {
  const known = (levels ?? []).filter((level) => rank(level) !== -1) as ReasoningEffort[];
  if (known.length === 0) {
    return rank(effort) > rank(HIGHEST_COMMON) ? HIGHEST_COMMON : effort;
  }
  const distance = (level: ReasoningEffort) => Math.abs(rank(level) - rank(effort));
  return [...known].sort((a, b) => distance(a) - distance(b) || rank(a) - rank(b))[0];
}

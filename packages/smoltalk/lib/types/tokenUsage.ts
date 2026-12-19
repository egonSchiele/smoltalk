import { z } from "zod";
export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  /** How many of `outputTokens` the model spent reasoning, when the provider
   *  says. Already counted and billed in `outputTokens`. */
  reasoningTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  inputAudioTokens?: number;
  outputAudioTokens?: number;
  totalTokens?: number;
};

export const TokenUsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  reasoningTokens: z.number().optional(),
  cachedInputTokens: z.number().optional(),
  cacheCreationInputTokens: z.number().optional(),
  inputAudioTokens: z.number().optional(),
  outputAudioTokens: z.number().optional(),
  totalTokens: z.number().optional(),
});

export function addTokenUsage(_a?: TokenUsage, _b?: TokenUsage): TokenUsage {
  let a = _a;
  let b = _b;
  if (a && !b) return a;
  if (b && !a) return b;
  if (!a && !b) return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  a = _a as TokenUsage;
  b = _b as TokenUsage;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...((a.reasoningTokens || b.reasoningTokens) && {
      reasoningTokens: (a.reasoningTokens || 0) + (b.reasoningTokens || 0),
    }),
    cachedInputTokens: (a.cachedInputTokens || 0) + (b.cachedInputTokens || 0),
    cacheCreationInputTokens:
      (a.cacheCreationInputTokens || 0) + (b.cacheCreationInputTokens || 0),
    inputAudioTokens: (a.inputAudioTokens || 0) + (b.inputAudioTokens || 0),
    outputAudioTokens: (a.outputAudioTokens || 0) + (b.outputAudioTokens || 0),
    totalTokens: (a.totalTokens || 0) + (b.totalTokens || 0),
  };
}

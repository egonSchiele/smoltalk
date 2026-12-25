export { LlamaCPP } from "./llamaCpp.js";
export { resolveModel } from "./resolveModel.js";
export type { DownloadProgress, ResolveModelOptions } from "./resolveModel.js";
export { embed } from "./embed.js";
export { decide } from "./decide.js";
export {
  disposeAll,
  disposeModel,
  loadedChatModelPaths,
  modelKey,
  acquireModelEntry,
  acquireEmbeddingEntry,
  acquireDecisionEntry,
} from "./nativeRegistry.js";
export type { ModelEntry, EmbeddingEntry, DecisionEntry } from "./nativeRegistry.js";

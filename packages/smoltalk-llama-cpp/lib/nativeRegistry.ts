import {
  DraftSequenceTokenPredictor,
  getLlama,
  LlamaLogLevel,
} from "node-llama-cpp";
import type {
  ChatWrapper,
  Llama,
  LlamaModel,
  LlamaContext,
  LlamaContextSequence,
  LlamaEmbeddingContext,
  LlamaDecisionContext,
} from "node-llama-cpp";
import { getLogger } from "smoltalk";
import path from "path";

/**
 * Module-level cache of native llama resources keyed by resolved model path.
 *
 * Why module-level and not on the LlamaCPP instance: smoltalk constructs a
 * fresh client per `text()` call (getClient in smoltalk core), so instance
 * state would create — and, because the client is discarded, never free — a
 * context per call. See smoltalk-llama-cpp-native-reuse-spec.md.
 *
 * The context + sequence are created ONCE per model and reused for the life of
 * the process. They are only ever disposed via disposeAll()/disposeModel(),
 * with nothing in flight. The generation path never disposes the context —
 * that per-call teardown races node-llama-cpp's fire-and-forget checkpoint
 * worker on SWA/hybrid models and produces a native use-after-free (bug.md).
 */

/** Native resources for one model, shared across all calls for that model.
 *  `draft` is the smaller model that drafts tokens for this one, when a call
 *  named one; its sequence is owned by the predictor on `sequence`.
 *  `wrappers` holds the chat wrapper each thinking setting resolved to,
 *  keyed by the setting, so the resolution runs once per setting. */
export type ModelEntry = {
  llama: Llama;
  model: LlamaModel;
  context: LlamaContext;
  sequence: LlamaContextSequence;
  draft?: { model: LlamaModel; context: LlamaContext; warnedSampling: boolean };
  wrappers: Record<string, ChatWrapper>;
  lock: AsyncLock;
};

/** What the draft predictor is tuned with: how many tokens the draft
 *  guesses at a time (node-llama-cpp's default is 16) and how sure it must
 *  be of a token to offer it (default 0.6). `allowSampling` lets a call
 *  with a temperature above zero run on a drafted model without the check
 *  in `LlamaCPP.checkSampledDraft`. */
export type DraftOptions = {
  maxTokens?: number;
  minConfidence?: number;
  allowSampling?: boolean;
};

/**
 * Native resources for one embedding model. A different context type from
 * ModelEntry's, created from the same kind of loaded model; the two
 * registries never share a model file (a path used for both chat and
 * embeddings is loaded twice).
 */
export type EmbeddingEntry = {
  llama: Llama;
  model: LlamaModel;
  context: LlamaEmbeddingContext;
  lock: AsyncLock;
};

/**
 * Native resources for one decision model. Like EmbeddingEntry, it never
 * shares a loaded model with a chat entry: a file used for chat and for
 * decisions is loaded twice. Sharing would need a rule for who disposes the
 * model, since disposing it here would take down a chat context using it.
 */
export type DecisionEntry = {
  model: LlamaModel;
  context: LlamaDecisionContext;
  lock: AsyncLock;
};

/**
 * A minimal FIFO async mutex. Generation on a shared sequence must be
 * serialized: overlapping generateResponse calls on one sequence corrupt KV
 * state, and disposal must not race an in-flight call.
 */
export class AsyncLock {
  private tail: Promise<void> = Promise.resolve();

  /**
   * Wait for exclusive access; returns a release function. Callers MUST call
   * release() (in a finally) exactly once, even on error/abort, or the lock
   * wedges. Used by the streaming path, which holds the lock across the whole
   * generator lifetime.
   */
  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = this.tail.then(() => next);
    await prev;
    return release;
  }

  /** Run fn under the lock, releasing even if fn throws. */
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

// One Llama binding per process — getLlama() is not memoized upstream, so we
// share a single promise rather than paying for a new binding per model.
let llamaPromise: Promise<Llama> | null = null;

function getSharedLlama(): Promise<Llama> {
  if (!llamaPromise) {
    llamaPromise = getLlama({ logLevel: LlamaLogLevel.error });
  }
  return llamaPromise;
}

/** One chat model of the registry. `loading` is the PROMISE of its entry, not
 *  the resolved entry, so two concurrent first calls for the same model share
 *  one loadModel()/createContext(). `ready` is set once that promise
 *  resolves. It lives here, beside the promise, so an entry that was disposed
 *  while it loaded can never mark the one that replaced it. */
type ChatSlot = { loading: Promise<ModelEntry>; ready: boolean };

const registry: Record<string, ChatSlot> = Object.create(null);

/**
 * The chat models this process holds ready to use, as resolved file paths
 * (the keys disposeModel() takes). Loads nothing. A model still loading, one
 * that failed or was disposed, and a model held only as a draft, for
 * embeddings or for decisions are left out.
 */
export function loadedChatModelPaths(): string[] {
  return Object.keys(registry).filter((key) => registry[key].ready);
}

function keyFor(modelDir: string, modelFile: string): string {
  return path.resolve(path.join(modelDir, modelFile));
}

/**
 * Ceiling on the auto-sized context. The KV cache is allocated UP FRONT at
 * full size for whatever context length the model advertises — with no cap,
 * a 262k-context model (Qwen3.5) allocates 9.2 GB of KV cache on a machine
 * with free memory, versus 1.7 GB at 32k, for measurably identical speed.
 * The `{max}` form keeps node-llama-cpp's automatic sizing (it still shrinks
 * under memory pressure) and leaves models that advertise less than the cap
 * (e.g. Gemma 3 at 32k) completely untouched.
 */
const MAX_CONTEXT_TOKENS = 32768;

// The context size and draft model each entry was created with, for the
// mismatch warnings in acquireModelEntry. Keyed like `registry`; undefined =
// the default cap, and no draft.
const contextSizeUsed: Record<string, number | undefined> = Object.create(null);
const draftUsed: Record<string, string | undefined> = Object.create(null);

/**
 * Speculative decoding: a draft model guesses the next several tokens, and
 * the main model checks the whole guess in one pass, which costs about the
 * same as producing one token. Every guess the main model agrees with is
 * kept, so the reply is what the main model would have written alone, only
 * sooner. The draft must share the main model's tokenizer, which in
 * practice means the smallest member of the same family.
 */
async function draftPredictor(
  llama: Llama,
  main: LlamaModel,
  mainContextSize: number,
  draftPath: string,
  options: DraftOptions | undefined,
): Promise<{
  predictor: DraftSequenceTokenPredictor;
  draft: { model: LlamaModel; context: LlamaContext; warnedSampling: boolean };
}> {
  const model = await llama.loadModel({ modelPath: draftPath });
  let context: LlamaContext;
  try {
    const mismatch = draftMismatch(main, model);
    if (mismatch !== null) {
      throw new Error(
        `smoltalk-llama-cpp: ${draftPath} cannot draft for ${main.filename}: ${mismatch}. ` +
          `A draft has to be a smaller model of the same family.`,
      );
    }
    // The draft holds the same tokens as the main sequence, so its context
    // is the main context's size, not another guess from free memory.
    context = await model.createContext({ contextSize: mainContextSize });
  } catch (error) {
    await model.dispose();
    throw error;
  }
  const predictor = new DraftSequenceTokenPredictor(context.getSequence(), options);
  return { predictor, draft: { model, context, warnedSampling: false } };
}

/**
 * Why the draft cannot stand in for the main model, or null when it can.
 * node-llama-cpp makes the same checks, but only inside the first
 * generation, where a failure leaves the loaded model cached and every later
 * call failing the same way. Checking here fails the load instead.
 */
export function draftMismatch(main: LlamaModel, draft: LlamaModel): string | null {
  if (main.vocabularyType !== draft.vocabularyType) {
    return `its vocabulary is ${draft.vocabularyType}, not ${main.vocabularyType}`;
  }
  if (main.tokens.bos !== draft.tokens.bos || main.tokens.eos !== draft.tokens.eos) {
    return "its start and end tokens differ";
  }
  if (
    main.tokens.shouldPrependBosToken !== draft.tokens.shouldPrependBosToken ||
    main.tokens.shouldAppendEosToken !== draft.tokens.shouldAppendEosToken
  ) {
    return "it adds start and end tokens differently";
  }
  return null;
}

async function createEntry(
  modelPath: string,
  contextSize: number | undefined,
  draftPath: string | undefined,
  draftOptions: DraftOptions | undefined,
): Promise<ModelEntry> {
  const llama = await getSharedLlama();
  const model = await llama.loadModel({ modelPath });
  const context = await model.createContext({
    contextSize: contextSize ?? { max: MAX_CONTEXT_TOKENS },
  });
  if (draftPath === undefined) {
    const sequence = context.getSequence();
    return { llama, model, context, sequence, wrappers: {}, lock: new AsyncLock() };
  }
  let drafted;
  try {
    drafted = await draftPredictor(llama, model, context.contextSize, draftPath, draftOptions);
  } catch (error) {
    // The rejection drops this entry from the registry, which would leave
    // the loaded main model unreachable and its native memory leaked.
    await context.dispose();
    await model.dispose();
    throw error;
  }
  const sequence = context.getSequence({ tokenPredictor: drafted.predictor });
  return {
    llama,
    model,
    context,
    sequence,
    draft: drafted.draft,
    wrappers: {},
    lock: new AsyncLock(),
  };
}

/**
 * Get (loading on first use) the shared native resources for a model. The
 * returned entry's context/sequence live until disposeAll()/disposeModel().
 *
 * `contextSize` (from `metadata.llamaCppContextSize`) overrides the default
 * context cap — an exact size, useful on hardware where >32k contexts are
 * worth their KV-cache memory. The context is created ONCE per model, so the
 * first call's value wins for the process lifetime; a later call asking for a
 * different size gets the existing context and a warning.
 */
export function acquireModelEntry(
  modelDir: string,
  modelFile: string,
  contextSize?: number,
  draftPath?: string,
  draftOptions?: DraftOptions,
): Promise<ModelEntry> {
  const key = keyFor(modelDir, modelFile);
  const draft = draftPath === undefined ? undefined : path.resolve(draftPath);
  const held = registry[key];
  if (!held) {
    const slot: ChatSlot = {
      loading: createEntry(key, contextSize, draft, draftOptions),
      ready: false,
    };
    registry[key] = slot;
    contextSizeUsed[key] = contextSize;
    draftUsed[key] = draft;
    slot.loading.then(
      () => {
        slot.ready = true;
      },
      () => {
        // If loading fails, drop the cached rejection so a later call can retry.
        if (registry[key] === slot) delete registry[key];
      },
    );
    return slot.loading;
  }
  if (contextSize !== contextSizeUsed[key]) {
    getLogger().warn(
      `llama.cpp: context for ${key} was already created with ` +
        `contextSize=${contextSizeUsed[key] ?? `{max: ${MAX_CONTEXT_TOKENS}}`}; ` +
        `ignoring llamaCppContextSize=${contextSize} on this call.`,
    );
  }
  if (draft !== draftUsed[key]) {
    // The first call for a model decides its draft, and smoltalk makes a new
    // client per call, so one early call without the setting decides for
    // the process. Say how to change it.
    getLogger().warn(
      `llama.cpp: ${key} was already loaded ` +
        `${draftUsed[key] === undefined ? "without a draft model" : `with draft model ${draftUsed[key]}`}; ` +
        `ignoring llamaCppDraftModel=${draftPath} on this call. To change it, call ` +
        `disposeModel("${key}") and try again, or call setup() on a client with the ` +
        `draft before any other call.`,
    );
  }
  return held.loading;
}

// Embedding entries, keyed by resolved model path like `registry`. Stored as
// promises for the same reason: concurrent first calls share one load.
const embeddingRegistry: Record<string, Promise<EmbeddingEntry>> =
  Object.create(null);

async function createEmbeddingEntry(
  modelPath: string,
): Promise<EmbeddingEntry> {
  const llama = await getSharedLlama();
  const model = await llama.loadModel({ modelPath });
  let context: LlamaEmbeddingContext;
  try {
    context = await model.createEmbeddingContext({
      contextSize: { max: MAX_CONTEXT_TOKENS },
    });
  } catch (error) {
    // The rejection drops this entry from the registry, which would leave
    // the loaded model unreachable and its native memory leaked.
    await model.dispose();
    throw error;
  }
  return { llama, model, context, lock: new AsyncLock() };
}

/**
 * Get (loading on first use) the embedding context for a model file. Lives
 * until disposeAll()/disposeModel(); never disposed per call, the same rule
 * as the chat contexts.
 */
export function acquireEmbeddingEntry(
  modelPath: string,
): Promise<EmbeddingEntry> {
  const key = path.resolve(modelPath);
  let entryPromise = embeddingRegistry[key];
  if (!entryPromise) {
    entryPromise = createEmbeddingEntry(key);
    embeddingRegistry[key] = entryPromise;
    // If loading fails, drop the cached rejection so a later call can retry.
    entryPromise.catch(() => {
      if (embeddingRegistry[key] === entryPromise) delete embeddingRegistry[key];
    });
  }
  return entryPromise;
}

// Decision entries, keyed by resolved model path like the other registries.
const decisionRegistry: Record<string, Promise<DecisionEntry>> =
  Object.create(null);

type ArchitectureMetadata = { decision?: { type?: unknown } };

/**
 * The decision type a dedicated decision model's GGUF declares, if any.
 * llama.cpp's converter writes `{architecture}.decision.type` on these files
 * (Julia-1 and Laya are `modern-bert` with type "laya"); an ordinary chat
 * model has no such key. node-llama-cpp's decision context cannot read their
 * answers: it loads them and answers every question uniformly.
 */
function dedicatedDecisionType(model: LlamaModel): string | undefined {
  const metadata = model.fileInfo.metadata as Record<string, unknown>;
  const general = metadata.general as { architecture?: string } | undefined;
  const architecture = general?.architecture;
  if (architecture === undefined) {
    return undefined;
  }
  const block = metadata[architecture] as ArchitectureMetadata | undefined;
  const type = block?.decision?.type;
  if (typeof type === "string") {
    return type;
  }
  return undefined;
}

async function createDecisionEntry(modelPath: string): Promise<DecisionEntry> {
  const llama = await getSharedLlama();
  const model = await llama.loadModel({ modelPath });
  const decisionType = dedicatedDecisionType(model);
  if (decisionType !== undefined) {
    await model.dispose();
    throw new Error(
      `${modelPath} is a dedicated decision model (${decisionType}). node-llama-cpp cannot read its answers; serve it with llama.cpp's llama-server and its /v1/systemone route.`,
    );
  }
  let context: LlamaDecisionContext;
  try {
    // The library's defaults: a context of at most 4,096 tokens.
    context = await model.createDecisionContext();
  } catch (error) {
    // The rejection drops this entry from the registry, which would leave
    // the loaded model unreachable and its native memory leaked.
    await model.dispose();
    throw error;
  }
  return { model, context, lock: new AsyncLock() };
}

/**
 * Get (loading on first use) the decision context for a model file. Lives
 * until disposeAll()/disposeModel(); never disposed per call, the same rule
 * as the chat and embedding contexts.
 */
export function acquireDecisionEntry(modelPath: string): Promise<DecisionEntry> {
  const key = path.resolve(modelPath);
  let entryPromise = decisionRegistry[key];
  if (!entryPromise) {
    entryPromise = createDecisionEntry(key);
    decisionRegistry[key] = entryPromise;
    // If loading fails, drop the cached rejection so a later call can retry.
    entryPromise.catch(() => {
      if (decisionRegistry[key] === entryPromise) {
        delete decisionRegistry[key];
      }
    });
  }
  return entryPromise;
}

async function disposeDecisionEntry(key: string): Promise<void> {
  const entryPromise = decisionRegistry[key];
  if (!entryPromise) {
    return;
  }
  delete decisionRegistry[key];

  let entry: DecisionEntry;
  try {
    entry = await entryPromise;
  } catch {
    // Entry never finished loading; nothing native to free.
    return;
  }

  await entry.lock.runExclusive(async () => {
    await entry.context.dispose();
    await entry.model.dispose();
  });
}

async function disposeEmbeddingEntry(key: string): Promise<void> {
  const entryPromise = embeddingRegistry[key];
  if (!entryPromise) return;
  delete embeddingRegistry[key];

  let entry: EmbeddingEntry;
  try {
    entry = await entryPromise;
  } catch {
    // Entry never finished loading; nothing native to free.
    return;
  }

  await entry.lock.runExclusive(async () => {
    await entry.context.dispose();
    await entry.model.dispose();
  });
}

/**
 * Dispose one model's native state: chat, embedding, and decision entries
 * alike. Each is a safe no-op for a key it does not hold. `key` is the
 * resolved model path (see acquireModelEntry / acquireEmbeddingEntry /
 * acquireDecisionEntry).
 */
export async function disposeModel(key: string): Promise<void> {
  await disposeChatEntry(key);
  await disposeEmbeddingEntry(key);
  await disposeDecisionEntry(key);
}

/**
 * Dispose one chat model's native state. Awaits the per-model lock (nothing
 * in flight), drains pending checkpoint work under the context lock via
 * clearHistory(), then frees the context and model. If the drain throws, the
 * context is intentionally leaked rather than freed (see below). Safe no-op
 * for unknown keys.
 */
async function disposeChatEntry(key: string): Promise<void> {
  const slot = registry[key];
  if (!slot) return;
  delete registry[key];
  delete contextSizeUsed[key];
  delete draftUsed[key];

  let entry: ModelEntry;
  try {
    entry = await slot.loading;
  } catch {
    // Entry never finished loading; nothing native to free.
    return;
  }

  await entry.lock.runExclusive(async () => {
    // Drain pending checkpoint work under the context lock. This is what makes
    // context.dispose() safe: clearHistory() serializes behind the fire-and-
    // forget checkpoint worker (bug.md). If it throws we can't assume the
    // worker finished, so freeing the context now would re-open the very
    // use-after-free this package exists to prevent — leak instead of crash.
    try {
      await entry.sequence.clearHistory();
    } catch (error) {
      getLogger().warn(
        "llama.cpp: clearHistory during dispose failed; leaking native context " +
          "to avoid a use-after-free:",
        (error as Error).message,
      );
      return;
    }
    await entry.context.dispose();
    await entry.model.dispose();
    // The draft's sequence belongs to the predictor on the main sequence,
    // which the main context's dispose has just taken down.
    if (entry.draft !== undefined) {
      await entry.draft.context.dispose();
      await entry.draft.model.dispose();
    }
  });
}

/** Resolve the registry key for a (dir, file) pair, e.g. for disposeModel. */
export function modelKey(modelDir: string, modelFile: string): string {
  return keyFor(modelDir, modelFile);
}

/**
 * Dispose every loaded model. For tests and long-lived embedders; normal CLI
 * runs can just exit. Callers must ensure nothing is mid-generation.
 */
export async function disposeAll(): Promise<void> {
  // A path held by more than one registry is disposed once.
  const keys = new Set([
    ...Object.keys(registry),
    ...Object.keys(embeddingRegistry),
    ...Object.keys(decisionRegistry),
  ]);
  await Promise.all([...keys].map((key) => disposeModel(key)));
}

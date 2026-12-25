import { afterEach, expect, it, vi } from "vitest";

/**
 * `loadedChatModelPaths()`: which chat models are ready, read without loading
 * any. The native layer is a fake whose loads finish when the test says so,
 * since a real GGUF can't load in CI.
 */

type Load = { path: string; finish: () => void; fail: () => void };

const native = vi.hoisted(() => ({ loads: [] as Load[] }));

vi.mock("node-llama-cpp", () => {
  const dispose = async (): Promise<void> => {};
  const context = {
    getSequence: () => ({ clearHistory: async () => {} }),
    dispose,
  };
  const model = {
    createContext: async () => context,
    createEmbeddingContext: async () => ({ dispose }),
    dispose,
  };
  return {
    getLlama: async () => ({
      loadModel: ({ modelPath }: { modelPath: string }) =>
        new Promise((resolve, reject) => {
          native.loads.push({
            path: modelPath,
            finish: () => resolve(model),
            fail: () => reject(new Error("no such model")),
          });
        }),
    }),
    LlamaLogLevel: { error: "error" },
  };
});

import {
  acquireEmbeddingEntry,
  acquireModelEntry,
  disposeAll,
  disposeModel,
  loadedChatModelPaths,
} from "./index.js";

/** Waits until `count` loads have started, and answers the last one. */
async function load(count: number): Promise<Load> {
  await vi.waitFor(() => expect(native.loads).toHaveLength(count));
  return native.loads[count - 1]!;
}

afterEach(async () => {
  await disposeAll();
  native.loads = [];
});

it("lists a chat model once it is ready, and not while it loads or after it is disposed", async () => {
  const entry = acquireModelEntry("/models", "chat.gguf");
  const loading = await load(1);
  expect(loadedChatModelPaths()).toEqual([]);

  loading.finish();
  await entry;
  expect(loadedChatModelPaths()).toEqual(["/models/chat.gguf"]);

  await disposeModel("/models/chat.gguf");
  expect(loadedChatModelPaths()).toEqual([]);
});

it("leaves out a load that failed and a model held for embeddings", async () => {
  const failed = acquireModelEntry("/models", "bad.gguf");
  (await load(1)).fail();
  await expect(failed).rejects.toThrow("no such model");

  const embedding = acquireEmbeddingEntry("/models/embed.gguf");
  (await load(2)).finish();
  await embedding;
  expect(loadedChatModelPaths()).toEqual([]);
});

it("does not count a load disposed while pending as the one that replaced it", async () => {
  const first = acquireModelEntry("/models", "chat.gguf");
  const firstLoad = await load(1);
  const disposed = disposeModel("/models/chat.gguf");
  const second = acquireModelEntry("/models", "chat.gguf");
  const secondLoad = await load(2);

  firstLoad.finish();
  await first;
  await disposed;
  expect(loadedChatModelPaths()).toEqual([]);

  secondLoad.finish();
  await second;
  expect(loadedChatModelPaths()).toEqual(["/models/chat.gguf"]);
});

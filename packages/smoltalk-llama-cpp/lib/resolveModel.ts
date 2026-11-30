import { stat } from "fs/promises";
import path from "path";
import { resolveModelFile } from "node-llama-cpp";

/** How far a download has got, in bytes. */
export type DownloadProgress = { downloadedSize: number; totalSize: number };

export type ResolveModelOptions = {
  /** Called as a download goes. When it is given, no progress bar is
   *  drawn: the caller shows progress its own way. */
  onProgress?: (progress: DownloadProgress) => void;
};

/** How a download shows its progress, as node-llama-cpp's options. */
type DownloadOutput = {
  cli: boolean;
  onProgress?: (progress: DownloadProgress) => void;
};

/**
 * Resolve a model reference to a local .gguf path. An existing file path is
 * returned as an absolute path (so the result is always directly consumable
 * as `config.model` — a bare relative filename would otherwise be mistaken
 * for a model name); anything else (hf: URIs, URLs, model names) is handed
 * to node-llama-cpp's resolveModelFile, which downloads into `cacheDir`.
 *
 * A download reports to `onProgress` when one is given. Without one, it
 * draws node-llama-cpp's progress bar, but only when stdout is a terminal.
 * The bar is written to stdout, so a program whose stdout is piped would
 * get it mixed into its output.
 */
export async function resolveModel(
  uriOrPath: string,
  cacheDir: string,
  options: ResolveModelOptions = {},
): Promise<string> {
  let existingFile = false;
  try {
    const stats = await stat(uriOrPath);
    existingFile = stats.isFile();
  } catch {
    existingFile = false;
  }
  if (existingFile) {
    return path.resolve(uriOrPath);
  }
  return resolveModelFile(uriOrPath, {
    directory: cacheDir,
    ...downloadOutput(options.onProgress, process.stdout.isTTY === true),
  });
}

/** How a download shows its progress: to the caller's `onProgress`, else
 *  as a bar on a terminal, else not at all. */
export function downloadOutput(
  onProgress: ResolveModelOptions["onProgress"],
  stdoutIsTerminal: boolean,
): DownloadOutput {
  if (onProgress !== undefined) {
    return { cli: false, onProgress };
  }
  return { cli: stdoutIsTerminal };
}

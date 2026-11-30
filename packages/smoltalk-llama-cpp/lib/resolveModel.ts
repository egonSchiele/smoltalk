import { stat } from "fs/promises";
import path from "path";
import { resolveModelFile } from "node-llama-cpp";
import type { LlamaCppModule } from "smoltalk";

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
 * draws node-llama-cpp's progress bar, but only on a terminal or in CI.
 * The bar is written to stdout, so a program whose stdout is piped would
 * get it mixed into its output. In CI, node-llama-cpp draws it as plain
 * lines, and a long download with none would look hung.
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
  const output = downloadOutput(options.onProgress, {
    terminal: process.stdout.isTTY === true,
    ci: isCI(process.env.CI),
  });
  return resolveModelFile(uriOrPath, {
    directory: cacheDir,
    cli: output.cli,
    onProgress: output.onProgress,
  });
}

/** How a download shows its progress: to the caller's `onProgress`, else
 *  as a bar on a terminal or in CI, else not at all. */
export function downloadOutput(
  onProgress: ResolveModelOptions["onProgress"],
  stdout: { terminal: boolean; ci: boolean },
): DownloadOutput {
  if (onProgress !== undefined) {
    return { cli: false, onProgress };
  }
  return { cli: stdout.terminal || stdout.ci };
}

/** Whether `CI` says this is CI, read as node-llama-cpp reads it (its
 *  `isCI`, which it doesn't export): "true" or "1". */
export function isCI(value: string | undefined): boolean {
  return (
    value !== undefined && ["true", "1"].includes(value.trim().toLowerCase())
  );
}

// smoltalk declares this function's type itself (`LlamaCppModule`) and loads
// the plugin with a cast, so nothing else checks that the two agree. This
// line fails the build when either side changes the arguments. (Test files
// are left out of the typecheck, so it can't live in one.)
resolveModel satisfies LlamaCppModule["resolveModel"];

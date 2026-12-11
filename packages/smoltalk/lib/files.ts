import { Result, failure } from "./types/result.js";
import type { SmolConfig } from "./types.js";
import { ProviderFileRef } from "./classes/message/contentParts.js";
import { BlobRef, loadBlob } from "./util/blobRef.js";
import { fileFamily } from "./util/attachments.js";
import { resolveApiKey } from "./util/provider.js";
import { openaiFileProvider } from "./files/openai.js";
import { anthropicFileProvider } from "./files/anthropic.js";
import { googleFileProvider } from "./files/google.js";
import { extensionForMime, extensionMatchesMime } from "./util/mime.js";
import { fileExtension } from "./util/fileExtension.js";

/** Default cap on a resolved upload's size. Callers can raise it via opts.maxBytes. */
export const DEFAULT_UPLOAD_BYTES = 100 * 1024 * 1024;

/**
 * Options for {@link uploadFile}.
 *
 * ⚠️ Security: `{ kind: "path" }` sources read any file the process can access —
 * do NOT pass untrusted user input as a path. `{ kind: "url" }` sources fetch
 * arbitrary http(s) URLs; in a server that accepts user URLs, treat this as an
 * SSRF surface (a full private-IP guard is a planned follow-up).
 *
 * Lifecycle: uploaded files persist on the provider until you call `deleteFile`
 * (OpenAI keeps them indefinitely — storage bills accrue; Anthropic applies a
 * retention window, so a cached ref can 404 later; Google auto-expires ~48h,
 * surfaced as `expiresAt`). `uploadFile` is the recommended path for files more
 * than a few MB — it sends bytes directly, avoiding the base64 round-trip that
 * inline attachments pay.
 */
export type UploadFileOptions = {
  provider: string;
  mimeType?: string;
  filename?: string;
  /** Max resolved size in bytes. Default {@link DEFAULT_UPLOAD_BYTES} (100 MB). */
  maxBytes?: number;
  apiKey?: SmolConfig["apiKey"];
};

export type FileProviderContext = {
  apiKey: string;
  /** The name to upload under. {@link uploadFile} always sets it. */
  filename: string;
};

export type FileProvider = {
  upload(data: Uint8Array, mimeType: string, ctx: FileProviderContext): Promise<Result<ProviderFileRef>>;
  delete(ref: ProviderFileRef, ctx: { apiKey: string }): Promise<Result<void>>;
};

const BUILT_INS: Record<"openai" | "anthropic" | "google", FileProvider> = {
  openai: openaiFileProvider,
  anthropic: anthropicFileProvider,
  google: googleFileProvider,
};

const registered: Record<string, FileProvider> = Object.create(null);
export function registerFileProvider(name: string, impl: FileProvider): void {
  registered[name] = impl;
}

/** Test-only: clear all registered custom providers so registrations don't leak across tests. */
export function _resetForTests(): void {
  for (const name of Object.keys(registered)) {
    delete registered[name];
  }
}

// First-party built-ins win (not registry-overridable); unknown → registry.
function selectProvider(provider: string): { impl: FileProvider; builtin: boolean } | null {
  const family = fileFamily(provider);
  if (family !== null) {
    return { impl: BUILT_INS[family], builtin: true };
  }
  const custom = registered[provider];
  if (custom) {
    return { impl: custom, builtin: false };
  }
  return null;
}

/** The last segment of a path or URL path, or undefined when it is empty. */
function lastSegment(path: string): string | undefined {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const segment = path.slice(slash + 1);
  if (segment === "") {
    return undefined;
  }
  return segment;
}

/**
 * The name a URL gives its file, decoded, or undefined when it gives none.
 * A slash decoded from "%2F" or "%5C" becomes "_", so the name stays a plain
 * file name.
 */
function urlFilename(url: string): string | undefined {
  try {
    const segment = lastSegment(new URL(url).pathname);
    if (segment === undefined) {
      return undefined;
    }
    return decodeURIComponent(segment).replace(/[/\\]/g, "_");
  } catch {
    return undefined;
  }
}

/**
 * The name to upload a file under: the caller's, else the source's own, else
 * "upload". A name whose extension does not stand for the MIME type gets the
 * MIME type's added ("upload.pdf", "2401.12345.pdf"), because OpenAI refuses
 * to read an uploaded file whose extension it does not know.
 */
function uploadFilename(source: BlobRef, filename: string | undefined, mimeType: string): string {
  let name = filename;
  if (name === undefined && source.kind === "path") {
    name = lastSegment(source.path);
  }
  if (name === undefined && source.kind === "url") {
    name = urlFilename(source.url);
  }
  if (name === undefined) {
    name = "upload";
  }
  const wanted = extensionForMime(mimeType);
  if (wanted !== "" && !extensionMatchesMime(fileExtension(name), mimeType)) {
    name += wanted;
  }
  return name;
}

export async function uploadFile(
  source: BlobRef,
  opts: UploadFileOptions,
): Promise<Result<ProviderFileRef>> {
  const sel = selectProvider(opts.provider);
  if (!sel) {
    return failure(`Provider "${opts.provider}" has no Files API. Supported: openai, anthropic, google.`);
  }

  const maxBytes = opts.maxBytes ?? DEFAULT_UPLOAD_BYTES;
  let loaded: { data: Uint8Array; mimeType?: string };
  try {
    loaded = await loadBlob(source, { maxBytes });
  } catch (err) {
    return failure(`Failed to load file for upload: ${(err as Error).message}`);
  }
  const mimeType = opts.mimeType ?? loaded.mimeType;
  if (!mimeType || mimeType.trim() === "") {
    return failure("Could not determine the file's MIME type; pass opts.mimeType.");
  }

  const apiKey = resolveApiKey(opts.provider, { apiKey: opts.apiKey });
  if (sel.builtin && !apiKey) {
    return failure(`No API key for provider "${opts.provider}". Set config.apiKey or the provider's env var.`);
  }
  const filename = uploadFilename(source, opts.filename, mimeType);
  return sel.impl.upload(loaded.data, mimeType, { apiKey: apiKey ?? "", filename });
}

export async function deleteFile(
  ref: ProviderFileRef,
  opts: { apiKey?: SmolConfig["apiKey"] } = {},
): Promise<Result<void>> {
  const sel = selectProvider(ref.provider);
  if (!sel) {
    return failure(`Provider "${ref.provider}" has no Files API.`);
  }
  const apiKey = resolveApiKey(ref.provider, { apiKey: opts.apiKey });
  if (sel.builtin && !apiKey) {
    return failure(`No API key for provider "${ref.provider}".`);
  }
  return sel.impl.delete(ref, { apiKey: apiKey ?? "" });
}

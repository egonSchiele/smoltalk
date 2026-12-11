/**
 * Shared extension/MIME knowledge for attachments and audio. One table per
 * format; every other ext↔MIME mapping in the package derives from these so
 * the forward and inverse maps can't drift apart.
 */

export type AudioFormat = {
  /** Primary file extension, without the dot. */
  extension: string;
  /** Canonical MIME type. */
  mimeType: string;
  /** Other MIME strings that identify the same container. */
  aliasMimeTypes: readonly string[];
  /** Other extensions that map to this format. */
  aliasExtensions: readonly string[];
};

export const AUDIO_FORMATS: readonly AudioFormat[] = [
  { extension: "mp3", mimeType: "audio/mpeg", aliasMimeTypes: ["audio/mp3"], aliasExtensions: ["mpeg", "mpga"] },
  { extension: "wav", mimeType: "audio/wav", aliasMimeTypes: ["audio/x-wav"], aliasExtensions: [] },
  { extension: "m4a", mimeType: "audio/m4a", aliasMimeTypes: ["audio/x-m4a"], aliasExtensions: [] },
  { extension: "mp4", mimeType: "audio/mp4", aliasMimeTypes: ["video/mp4"], aliasExtensions: [] },
  { extension: "ogg", mimeType: "audio/ogg", aliasMimeTypes: [], aliasExtensions: [] },
  { extension: "flac", mimeType: "audio/flac", aliasMimeTypes: [], aliasExtensions: [] },
  { extension: "webm", mimeType: "audio/webm", aliasMimeTypes: [], aliasExtensions: [] },
  { extension: "aac", mimeType: "audio/aac", aliasMimeTypes: [], aliasExtensions: [] },
  { extension: "aiff", mimeType: "audio/aiff", aliasMimeTypes: ["audio/x-aiff"], aliasExtensions: ["aif"] },
];

const IMAGE_AND_DOCUMENT_EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
};

function buildExtToMime(): Record<string, string> {
  const table: Record<string, string> = { ...IMAGE_AND_DOCUMENT_EXT_TO_MIME };
  for (const format of AUDIO_FORMATS) {
    table[`.${format.extension}`] = format.mimeType;
    for (const alias of format.aliasExtensions) {
      table[`.${alias}`] = format.mimeType;
    }
  }
  return table;
}

/** Extension (with leading dot, lowercase) → MIME, across images, PDF, and audio. */
export const EXT_TO_MIME: Record<string, string> = buildExtToMime();

// Strips parameters (e.g. ";codecs=opus") and normalizes case, so MediaRecorder-
// style MIME strings like "audio/webm;codecs=opus" or "AUDIO/MPEG" still match.
export function canonicalizeMime(mime: string): string {
  return mime.split(";")[0].trim().toLowerCase();
}

// Document types a Files API accepts that smoltalk never infers from a path.
// Used only to name an upload, so they stay out of EXT_TO_MIME.
const UPLOAD_ONLY_MIME_TO_EXT: Record<string, string> = {
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/markdown": ".md",
  "text/html": ".html",
  "application/json": ".json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};

/** The usual extension (with its dot) for a MIME string, or "" when unknown. */
export function extensionForMime(mime: string): string {
  const audio = audioFormatForMime(mime);
  if (audio !== null) {
    return `.${audio.extension}`;
  }
  const canonical = canonicalizeMime(mime);
  for (const [extension, mimeType] of Object.entries(IMAGE_AND_DOCUMENT_EXT_TO_MIME)) {
    if (mimeType === canonical) {
      return extension;
    }
  }
  if (Object.hasOwn(UPLOAD_ONLY_MIME_TO_EXT, canonical)) {
    return UPLOAD_ONLY_MIME_TO_EXT[canonical];
  }
  return "";
}

/** The MIME type an extension (with its dot) stands for, or undefined when unknown. */
function mimeForExtension(extension: string): string | undefined {
  const lower = extension.toLowerCase();
  if (Object.hasOwn(EXT_TO_MIME, lower)) {
    return EXT_TO_MIME[lower];
  }
  for (const [mimeType, uploadExtension] of Object.entries(UPLOAD_ONLY_MIME_TO_EXT)) {
    if (uploadExtension === lower) {
      return mimeType;
    }
  }
  return undefined;
}

/**
 * Whether an extension (with its dot) stands for the given MIME type:
 * ".jpeg" for "image/jpeg", ".mpga" for "audio/mpeg". An unknown extension,
 * such as the ".12345" of "2401.12345", stands for no type.
 */
export function extensionMatchesMime(extension: string, mime: string): boolean {
  const named = mimeForExtension(extension);
  if (named === undefined) {
    return false;
  }
  if (named === canonicalizeMime(mime)) {
    return true;
  }
  // Audio aliases: ".mp4" names "audio/mp4", which "video/mp4" also identifies.
  const audio = audioFormatForMime(mime);
  return audio !== null && audio === audioFormatForMime(named);
}

/** The audio format a MIME string identifies, or null when unrecognized. */
export function audioFormatForMime(mime: string): AudioFormat | null {
  const canonical = canonicalizeMime(mime);
  for (const format of AUDIO_FORMATS) {
    if (format.mimeType === canonical) {
      return format;
    }
    if (format.aliasMimeTypes.includes(canonical)) {
      return format;
    }
  }
  return null;
}

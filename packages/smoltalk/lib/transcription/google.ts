import { bytesToBase64, utf8ByteLength } from "../util/base64.js";
import {
  type AudioTranscriptionConfig,
  type GenerateContentConfig,
  type GenerateContentResponse,
  type Part,
} from "@google/genai";
import { getModelForProvider, isSpeechToTextModel } from "../models.js";
import { Result, success, failure } from "../types/result.js";
import { BaseTranscriptionClient } from "./baseTranscriptionClient.js";
import type {
  TranscriptionResult,
  TranscriptionWord,
} from "../transcription.js";
import { normalizeGoogleAudioUsage } from "../util/googleAudioUsage.js";
import { googleAudioWireMime } from "../util/audioMime.js";
import { createGoogleClient } from "../util/googleClient.js";

// Gemini's inline request cap is 20 MB for the *entire* request (audio bytes,
// base64 expansion, prompt, and SDK envelope), not the raw file alone.
const GOOGLE_INLINE_REQUEST_MAX_BYTES = 20_000_000;

/** Parse a protobuf duration such as "0.160s". A missing value means zero. */
function durationToSeconds(duration: string | undefined): number {
  if (duration === undefined) {
    return 0;
  }
  return Number.parseFloat(duration);
}

/** Join the text parts of a reply. */
function transcriptText(response: GenerateContentResponse): string {
  let text = "";
  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    text += part.text ?? "";
  }
  return text;
}

/** Copy the language and word timings of a dedicated model's reply onto the result. */
function addTranscriptionDetails(
  result: TranscriptionResult,
  response: GenerateContentResponse,
): void {
  const words: TranscriptionWord[] = [];
  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    const transcription = part.audioTranscription;
    if (transcription === undefined) {
      continue;
    }
    if (transcription.languageCode && !result.language) {
      result.language = transcription.languageCode;
    }
    for (const word of transcription.words ?? []) {
      words.push({
        start: durationToSeconds(word.startOffset),
        end: durationToSeconds(word.endOffset),
        word: word.word ?? "",
      });
    }
  }
  if (words.length > 0) {
    result.words = words;
  }
}

/**
 * Gemini transcribes in two ways. Dedicated transcription models (registry type
 * "speech-to-text") take the audio alone and are configured through
 * audioTranscriptionConfig; they ignore text instructions. Multimodal models
 * are asked for a transcript in a text instruction.
 */
export class GoogleTranscriptionClient extends BaseTranscriptionClient {
  // No try/catch: BaseTranscriptionClient.transcribe() is the exception boundary.
  protected async _transcribe(
    data: Uint8Array,
    mimeType: string,
  ): Promise<Result<TranscriptionResult>> {
    if (!this.config.apiKey) {
      return failure("No Google API key provided. Set apiKey.google or GEMINI_API_KEY.");
    }
    const model = getModelForProvider(
      this.config.provider,
      this.config.model,
      this.config.modelData,
    );
    const dedicated = model !== undefined && isSpeechToTextModel(model);
    const optionError = this.unsupportedOption(dedicated);
    if (optionError !== null) {
      return failure(optionError);
    }

    const base64 = bytesToBase64(data);
    const parts: Part[] = [
      { inlineData: { mimeType: googleAudioWireMime(mimeType), data: base64 } },
    ];
    if (!dedicated) {
      parts.push({ text: this.instruction() });
    }
    const request = {
      model: this.config.model,
      contents: [{ role: "user", parts }],
    };
    if (utf8ByteLength(JSON.stringify(request)) > GOOGLE_INLINE_REQUEST_MAX_BYTES) {
      return failure(
        "Audio and instructions exceed Gemini's 20 MB inline request limit; use a smaller source.",
      );
    }

    const ai = createGoogleClient(this.config.apiKey);
    // Signal is passed at call time (not part of `request`) so the encoded-size
    // check above measures only the payload. Gemini's abortSignal is client-only:
    // it tears down the request but does not stop server-side billing.
    const config: GenerateContentConfig = { abortSignal: this.config.abortSignal };
    if (dedicated) {
      const transcriptionConfig = this.transcriptionConfig();
      if (transcriptionConfig !== undefined) {
        config.audioTranscriptionConfig = transcriptionConfig;
      }
    }
    const res = await ai.models.generateContent({ ...request, config });
    const usage = normalizeGoogleAudioUsage(res.usageMetadata, "input");

    const result: TranscriptionResult = { text: "", raw: res };
    if (usage) result.usage = usage;
    if (dedicated) {
      result.text = transcriptText(res);
      addTranscriptionDetails(result, res);
    } else {
      result.text = res.text ?? "";
    }
    return success(result);
  }

  private unsupportedOption(dedicated: boolean): string | null {
    const granularity = this.config.timestampGranularity;
    if (!dedicated) {
      if (granularity !== undefined) {
        return "Gemini transcription does not support timestampGranularity.";
      }
      return null;
    }
    if (granularity === "segment") {
      return `Model "${this.config.model}" does not support segment timestamps; use timestampGranularity "word".`;
    }
    if (this.config.prompt) {
      return `Model "${this.config.model}" ignores text instructions, so it does not support the prompt option.`;
    }
    return null;
  }

  private instruction(): string {
    let instruction =
      "Transcribe the following audio verbatim. Output only the transcript text, with no commentary.";
    if (this.config.language) {
      instruction += ` The audio is in ${this.config.language}.`;
    }
    if (this.config.prompt) {
      instruction += ` ${this.config.prompt}`;
    }
    return instruction;
  }

  private transcriptionConfig(): AudioTranscriptionConfig | undefined {
    const config: AudioTranscriptionConfig = {};
    if (this.config.language) {
      config.languageCodes = [this.config.language];
    }
    if (this.config.timestampGranularity === "word") {
      config.wordTimestamp = true;
    }
    if (Object.keys(config).length === 0) {
      return undefined;
    }
    return config;
  }
}

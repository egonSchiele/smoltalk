import { z } from "zod";
import {
  mergeModelData,
  mergeHostedTools,
  type ModelDataBlob,
  type HostedTool,
  type HostedToolPrice,
} from "./modelData.js";
import type { PriceChange } from "./util/priceChange.js";
export const providers = [
  "ollama",
  "openai",
  "openai-responses",
  "openai-subscription",
  "anthropic",
  "google",
  "replicate",
  "modal",
  "openrouter",
  "deepinfra",
  "litellm",
  "openai-compat",
  "groq",
  "mlx",
] as const;
export const ProviderSchema = z.enum(providers);
export type Provider = z.infer<typeof ProviderSchema>;

export type BaseModel = {
  modelName: string;
  provider: string;
  description?: string;
  // costs per 1M tokens, in dollars
  inputTokenCost?: number;
  cachedInputTokenCost?: number;
  cacheCreationInputTokenCost?: number;
  outputTokenCost?: number;
  inputAudioTokenCost?: number; // per 1M audio-input tokens
  outputAudioTokenCost?: number; // per 1M audio-output tokens
  disabled?: boolean;
  costUnit?: "tokens" | "characters" | "minutes";
  // Commodity metadata (adopted from models.dev).
  knowledge?: string; // knowledge-cutoff date, ISO
  releaseDate?: string;
  lastUpdated?: string;
  family?: string;
  openWeights?: boolean;
  /** An announced price change. See `currentRates`. */
  priceChange?: PriceChange;
};

export type SpeechToTextModel = BaseModel & {
  type: "speech-to-text";
  perMinuteCost?: number;
  /** Provider's minimum billable duration in seconds (e.g. Groq bills >= 10s). */
  minimumBillableSeconds?: number;
  /** Canonical MIME types accepted after alias normalization through AUDIO_FORMATS. */
  supportedMimeTypes?: readonly string[];
  /** Provider upload cap in bytes. */
  maxBytes?: number;
};

export type TextToSpeechModel = BaseModel & {
  type: "text-to-speech";
  perCharacterCost?: number; // USD per input Unicode code point
  /** Input cap in Unicode code points. */
  maxInputChars?: number;
  /** Accepted values for the speed option. */
  speedRange?: { min: number; max: number };
  /** Output formats the provider can render for this model. */
  formats?: readonly string[];
};

export type ImageModel = BaseModel & {
  type: "image";
  costPerImage?: number;
  // Token-based pricing (e.g. gpt-image-1).
  // BaseModel already provides inputTokenCost / cachedInputTokenCost /
  // outputTokenCost for text tokens.
  inputImageTokenCost?: number; // cost per 1M image-input tokens
  outputImageTokenCost?: number; // cost per 1M image-output tokens
  outputType?: "FileOutput" | "Array";
};

export type TextModel = BaseModel & {
  type: "text";
  maxInputTokens: number;
  maxOutputTokens: number;
  outputTokensPerSecond?: number;
  reasoning?: {
    /** Available effort/thinking levels (provider-specific). Omit for budget-based thinking (Anthropic, Gemini 2.5). */
    levels?: readonly string[];
    /** Default reasoning level */
    defaultLevel?: string;
    /**
     * Anthropic thinking API shape:
     *   "adaptive" → `thinking: {type: "adaptive"}` + `output_config: {effort}`
     *               (Opus 4.6/4.7/4.8, Sonnet 4.6). Required on 4.7+, where the
     *               legacy `enabled` form returns a 400.
     *   "budget"   → `thinking: {type: "enabled", budget_tokens: N}`
     *               (Haiku 4.5 and older models).
     * Omit for non-Anthropic models.
     */
    thinkingStyle?: "adaptive" | "budget";
    /** Whether reasoning/thinking can be fully disabled */
    canDisable?: boolean;
    /** Whether the response includes visible thinking content (thinking blocks/parts) */
    outputsThinking?: boolean;
    /** Whether cryptographic thinking signatures are returned for round-tripping */
    outputsSignatures?: boolean;
  };
  modalities?: { input: string[]; output: string[] };
  /** Audio-input constraints when this multimodal model is used for transcription. */
  supportedMimeTypes?: readonly string[];
  maxBytes?: number;
  structuredOutput?: boolean;
  temperatureSupported?: boolean;
  /** The Responses API puts `instructions` after `input` for this model, and
   *  never caches them (GPT-6.2 and later). See
   *  `SmolOpenAiResponses.convertMessages`. */
  instructionsAfterInput?: boolean;
  /** False for a model that refuses a request that forces a tool call. */
  forcedToolUse?: boolean;
  /** Pricing that applies above a context-size threshold (e.g. Gemini >200k). */
  longContext?: {
    thresholdTokens: number;
    inputTokenCost?: number;
    outputTokenCost?: number;
    cachedInputTokenCost?: number;
    cacheCreationInputTokenCost?: number;
  };
};

export type EmbeddingsModel = {
  type: "embeddings";
  modelName: string;
  provider: string;
  disabled?: boolean;

  // costs per 1M tokens, in dollars
  tokenCost?: number;
};

/**
 * A decision model answers typed questions about a state with probabilities
 * instead of generating text. See `lib/decide.ts`.
 */
export type DecisionModel = {
  type: "decision";
  modelName: string;
  provider: string;
  description?: string;
  /** Cost per 1M input tokens, in dollars. Output is free. */
  inputTokenCost?: number;
  /** An announced price change. See `currentRates`. */
  priceChange?: PriceChange;
  /** The most questions one request may carry. */
  maxQuestions?: number;
};

export type ModelType =
  | SpeechToTextModel
  | TextToSpeechModel
  | TextModel
  | EmbeddingsModel
  | ImageModel
  | DecisionModel;

export const speechToTextModels = [
  {
    type: "speech-to-text",
    modelName: "whisper-1",
    description: "Scheduled shutdown February 26, 2027 (announced 2026-08-26); use gpt-transcribe or gpt-live-transcribe instead.",
    perMinuteCost: 0.006,
    provider: "openai",
    supportedMimeTypes: [
      "audio/flac", "audio/mpeg", "audio/mp4", "audio/m4a", "audio/ogg",
      "audio/wav", "audio/webm",
    ],
    maxBytes: 25 * 1024 * 1024,
  },
  {
    type: "speech-to-text",
    modelName: "gpt-transcribe",
    description: "OpenAI's transcription model on v1/audio/transcriptions; the named replacement for whisper-1.",
    perMinuteCost: 0.0045, // verified 2026-09-27
    provider: "openai",
  },
  {
    type: "speech-to-text",
    modelName: "whisper-large-v3",
    provider: "groq",
    perMinuteCost: 0.00185, // $0.111/hr, verified 2026-08-09
    minimumBillableSeconds: 10, // Groq bills a 10s minimum per request
    supportedMimeTypes: [
      "audio/flac", "audio/mpeg", "audio/mp4", "audio/m4a", "audio/ogg",
      "audio/wav", "audio/webm",
    ],
    // Conservative free-tier / direct-attachment cap; Groq's developer tier
    // allows 100 MB, but a single baked-in record cannot vary by account tier.
    maxBytes: 25 * 1024 * 1024,
  },
  {
    type: "speech-to-text",
    modelName: "whisper-large-v3-turbo",
    provider: "groq",
    perMinuteCost: 0.000667, // $0.04/hr, verified 2026-08-09
    minimumBillableSeconds: 10, // Groq bills a 10s minimum per request
    supportedMimeTypes: [
      "audio/flac", "audio/mpeg", "audio/mp4", "audio/m4a", "audio/ogg",
      "audio/wav", "audio/webm",
    ],
    maxBytes: 25 * 1024 * 1024,
  },
  {
    type: "speech-to-text",
    modelName: "gemini-transcribe-1",
    provider: "google",
    description: "Google's transcription model (GA 2026-12-10), replacing gemini-3.5-transcribe. Billed by token: $1.25 per 1M audio input and $7.50 per 1M text output (about $0.0032 per minute).",
    inputTokenCost: 1.25,
    inputAudioTokenCost: 1.25,
    outputTokenCost: 7.5,
    supportedMimeTypes: [
      "audio/wav", "audio/mpeg", "audio/aac", "audio/ogg", "audio/flac", "audio/aiff",
      "audio/m4a", "audio/webm",
    ],
    // Raw cap leaving room for base64 expansion under Gemini's 20 MB inline
    // request limit.
    maxBytes: 14_000_000,
  },
  {
    type: "speech-to-text",
    modelName: "gemini-3.5-transcribe",
    provider: "google",
    description: "Google's previous transcription model (August 2026); not deprecated. Prefer gemini-transcribe-1. Billed by token: $2 per 1M audio input and $12 per 1M text output (about $0.005 per minute).",
    inputTokenCost: 2,
    inputAudioTokenCost: 2,
    outputTokenCost: 12,
    supportedMimeTypes: [
      "audio/wav", "audio/mpeg", "audio/aac", "audio/ogg", "audio/flac", "audio/aiff",
      "audio/m4a", "audio/webm",
    ],
    // Raw cap leaving room for base64 expansion under Gemini's 20 MB inline
    // request limit.
    maxBytes: 14_000_000,
  },
] as const;

export const textToSpeechModels = [
  {
    type: "text-to-speech",
    modelName: "tts-1",
    description: "Scheduled shutdown January 6, 2027 (announced 2026-10-01); migrate to gpt-realtime-2.1-mini.",
    perCharacterCost: 0.000015,
    provider: "openai",
    maxInputChars: 4096,
    speedRange: { min: 0.25, max: 4 },
    formats: ["mp3", "opus", "aac", "flac", "wav", "pcm"],
  },
  {
    type: "text-to-speech",
    modelName: "tts-1-hd",
    description: "Scheduled shutdown January 6, 2027 (announced 2026-10-01); migrate to gpt-realtime-2.1-mini.",
    perCharacterCost: 0.00003,
    provider: "openai",
    maxInputChars: 4096,
    speedRange: { min: 0.25, max: 4 },
    formats: ["mp3", "opus", "aac", "flac", "wav", "pcm"],
  },
  {
    type: "text-to-speech",
    modelName: "canopylabs/orpheus-v1-english",
    provider: "groq",
    perCharacterCost: 0.000022, // $22 / 1M chars, verified 2026-08-09
    maxInputChars: 200,
    formats: ["wav"],
  },
  {
    type: "text-to-speech",
    modelName: "canopylabs/orpheus-arabic-saudi",
    provider: "groq",
    perCharacterCost: 0.00004, // $40 / 1M chars, verified 2026-08-09
    maxInputChars: 200,
    formats: ["wav"],
  },
  // Gemini TTS is token-billed (text input + audio output). No maxInputChars:
  // Gemini documents a 32k-token context, and characters are not a sound proxy.
  {
    type: "text-to-speech",
    modelName: "gemini-3.8-flash-tts",
    provider: "google",
    description: "Gemini 3.8 Flash TTS (GA 2026-09-22). Introductory pricing through December 31, 2026; $1.00 input / $18.00 audio output per 1M from January 1, 2027.",
    inputTokenCost: 0.5, // $/1M text-input tokens, verified 2026-09-27
    outputAudioTokenCost: 9.0, // $/1M audio-output tokens
    priceChange: { date: "2027-01-01", inputTokenCost: 1.0, outputAudioTokenCost: 18.0 },
    formats: ["pcm", "wav"],
  },
  {
    type: "text-to-speech",
    modelName: "gemini-3.8-flash-lite-tts",
    provider: "google",
    description: "Gemini 3.8 Flash-Lite TTS (GA 2026-09-22). Introductory pricing through December 31, 2026; $1.00 input / $12.00 audio output per 1M from January 1, 2027.",
    inputTokenCost: 0.5, // $/1M text-input tokens, verified 2026-09-27
    outputAudioTokenCost: 6.0, // $/1M audio-output tokens
    priceChange: { date: "2027-01-01", inputTokenCost: 1.0, outputAudioTokenCost: 12.0 },
    formats: ["pcm", "wav"],
  },
  {
    type: "text-to-speech",
    modelName: "gemini-3.1-flash-tts-preview",
    provider: "google",
    description: "Legacy preview model. Scheduled shutdown January 30, 2027 (postponed from December 18, 2026); migrate to gemini-3.8-flash-tts or gemini-3.8-flash-lite-tts.",
    inputTokenCost: 1.0, // $/1M text-input tokens, verified 2026-09-21
    outputAudioTokenCost: 20.0, // $/1M audio-output tokens
    formats: ["pcm", "wav"],
  },
  {
    type: "text-to-speech",
    modelName: "gemini-2.5-flash-preview-tts",
    provider: "google",
    description: "Legacy preview model. Scheduled shutdown January 30, 2027 (postponed from December 18, 2026); migrate to gemini-3.8-flash-tts or gemini-3.8-flash-lite-tts.",
    inputTokenCost: 0.5, // $/1M text-input tokens, verified 2026-08-09
    outputAudioTokenCost: 10.0, // $/1M audio-output tokens
    formats: ["pcm", "wav"],
  },
  {
    type: "text-to-speech",
    modelName: "gemini-2.5-pro-preview-tts",
    provider: "google",
    description: "Legacy preview model. Scheduled shutdown January 30, 2027 (postponed from December 18, 2026); migrate to gemini-3.8-flash-tts or gemini-3.8-flash-lite-tts.",
    inputTokenCost: 1.0, // $/1M text-input tokens, verified 2026-08-09
    outputAudioTokenCost: 20.0, // $/1M audio-output tokens
    formats: ["pcm", "wav"],
  },
] as const;

export const textModels = [
  {
    type: "text",
    modelName: "gpt-4o-mini",
    description: "GPT-4o mini ('o' for 'omni') is a fast, affordable small model for focused tasks. It accepts both text and image inputs, and produces text outputs (including Structured Outputs). It is ideal for fine-tuning, and model outputs from a larger model like GPT-4o can be distilled to GPT-4o-mini to produce similar results at lower cost and latency. Knowledge cutoff: October 2023. Scheduled shutdown January 14, 2027 (announced 2026-10-14); migrate to gpt-6-luna.",
    maxInputTokens: 128000,
    maxOutputTokens: 16384,
    inputTokenCost: 0.15,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 0.6,
    outputTokensPerSecond: 55,
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2023-10-01",
    releaseDate: "2024-07-18",
    lastUpdated: "2024-07-18",
    family: "gpt-mini",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-4o",
    description: "GPT-4o ('o' for 'omni') is our versatile, high-intelligence flagship model. It accepts both text and image inputs, and produces text outputs (including Structured Outputs). Knowledge cutoff: October 2023. Scheduled shutdown January 14, 2027 for the gpt-4o-2024-08-06 and gpt-4o-2024-11-20 snapshots (announced 2026-10-14); migrate to gpt-6-luna.",
    maxInputTokens: 128000,
    maxOutputTokens: 16384,
    inputTokenCost: 2.5,
    cachedInputTokenCost: 1.25,
    outputTokenCost: 10,
    outputTokensPerSecond: 120,
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2023-10-01",
    releaseDate: "2024-05-13",
    lastUpdated: "2024-08-06",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "o3",
    description: "o3 is a reasoning model that sets a new standard for math, science, coding, visual reasoning tasks, and technical writing. Part of the o-series of reasoning models. Knowledge cutoff: June 2024. Shuts down December 11, 2026 (announced 2026-06-11); migrate to gpt-6.2-sol.",
    disabled: true,
    maxInputTokens: 200000,
    maxOutputTokens: 100000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.5,
    outputTokenCost: 8,
    outputTokensPerSecond: 124,
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2024-06-01",
    releaseDate: "2025-04-16",
    lastUpdated: "2025-04-16",
    family: "o",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "o3-mini",
    description: "o3-mini is our most recent small reasoning model, providing high intelligence at the same cost and latency targets of o1-mini. o3-mini also supports key developer features, like Structured Outputs, function calling, Batch API, and more. Like other models in the o-series, it is designed to excel at science, math, and coding tasks. Knowledge cutoff: June 2024. Shut down October 23, 2026; use gpt-5.6-sol instead.",
    disabled: true,
    maxInputTokens: 200000,
    maxOutputTokens: 100000,
    inputTokenCost: 1.1,
    cachedInputTokenCost: 0.55,
    outputTokenCost: 4.4,
    outputTokensPerSecond: 214,
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text"],
      output: ["text"],
    },
    knowledge: "2024-05",
    releaseDate: "2024-12-20",
    lastUpdated: "2025-01-29",
    family: "o-mini",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "o4-mini",
    description: "Latest small o-series model optimized for fast, effective reasoning with exceptional performance in coding and visual tasks. Knowledge cutoff: June 2024. Shut down October 23, 2026; use gpt-5.6-terra instead.",
    disabled: true,
    maxInputTokens: 200000,
    maxOutputTokens: 100000,
    inputTokenCost: 1.1,
    cachedInputTokenCost: 0.275,
    outputTokenCost: 4.4,
    outputTokensPerSecond: 135,
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-05",
    releaseDate: "2025-04-16",
    lastUpdated: "2025-04-16",
    family: "o-mini",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "o3-pro",
    description: "o3-pro uses more compute for complex reasoning tasks. Available via Responses API only. Requests may take several minutes. Knowledge cutoff: June 2024. Shuts down December 11, 2026 (announced 2026-06-11); migrate to gpt-6.2-sol with `reasoning.mode: pro` in the Responses API.",
    disabled: true,
    maxInputTokens: 200000,
    maxOutputTokens: 100000,
    inputTokenCost: 20,
    outputTokenCost: 80,
    reasoning: {
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-05",
    releaseDate: "2025-06-10",
    lastUpdated: "2025-06-10",
    family: "o-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "o1",
    description: "o1 is a reasoning model designed to excel at complex reasoning tasks including science, math, and coding. The knowledge cutoff for o1 models is October, 2023. Shut down October 23, 2026; use gpt-5.6-sol instead.",
    disabled: true,
    maxInputTokens: 200000,
    maxOutputTokens: 100000,
    inputTokenCost: 15,
    cachedInputTokenCost: 7.5,
    outputTokenCost: 60,
    outputTokensPerSecond: 100,
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2023-09",
    releaseDate: "2024-12-05",
    lastUpdated: "2024-12-05",
    family: "o",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-4-turbo",
    description: "GPT-4 is an older version of a high-intelligence GPT model, usable in Chat Completions. Learn more in the text generation guide. The knowledge cutoff for the latest GPT-4 Turbo version is December, 2023.",
    maxInputTokens: 128000,
    maxOutputTokens: 4096,
    inputTokenCost: 10,
    outputTokenCost: 30,
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2023-12",
    releaseDate: "2023-11-06",
    lastUpdated: "2024-04-09",
    family: "gpt",
    openWeights: false,
    structuredOutput: false,
    temperatureSupported: true,
    disabled: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-4",
    description: "GPT-4 is an older version of a high-intelligence GPT model, usable in Chat Completions. Learn more in the text generation guide. The knowledge cutoff for the latest GPT-4 Turbo version is December, 2023.",
    maxInputTokens: 8192,
    maxOutputTokens: 8192,
    inputTokenCost: 30,
    outputTokenCost: 60,
    modalities: {
      input: ["text"],
      output: ["text"],
    },
    knowledge: "2023-11",
    releaseDate: "2023-11-06",
    lastUpdated: "2024-04-09",
    family: "gpt",
    openWeights: false,
    structuredOutput: false,
    temperatureSupported: true,
    disabled: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-3.5-turbo",
    description: "GPT-3.5 Turbo models can understand and generate natural language or code and have been optimized for chat using the Chat Completions API but work well for non-chat tasks as well. gpt-4o-mini should be used in place of gpt-3.5-turbo, as it is cheaper, more capable, multimodal, and just as fast.",
    maxInputTokens: 16385,
    maxOutputTokens: 4096,
    inputTokenCost: 0.5,
    cachedInputTokenCost: 0,
    outputTokenCost: 1.5,
    modalities: {
      input: ["text"],
      output: ["text"],
    },
    knowledge: "2021-09-01",
    releaseDate: "2023-03-01",
    lastUpdated: "2023-11-06",
    family: "gpt",
    openWeights: false,
    structuredOutput: false,
    temperatureSupported: true,
    disabled: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-4.1",
    description: "GPT-4.1 excels at instruction following and tool calling with 1M token context window. Knowledge cutoff: June 2024. Scheduled shutdown January 14, 2027 (announced 2026-10-14); migrate to gpt-6-luna.",
    maxInputTokens: 1047576,
    maxOutputTokens: 32768,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.5,
    outputTokenCost: 8,
    outputTokensPerSecond: 113,
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2024-06-01",
    releaseDate: "2025-04-14",
    lastUpdated: "2025-04-14",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-4.1-mini",
    description: "GPT-4.1 mini excels at instruction following and tool calling with 1M token context window and low latency. Knowledge cutoff: June 2024. Scheduled shutdown January 14, 2027 (announced 2026-10-14); migrate to gpt-6-luna.",
    maxInputTokens: 1047576,
    maxOutputTokens: 32768,
    inputTokenCost: 0.4,
    cachedInputTokenCost: 0.1,
    outputTokenCost: 1.6,
    outputTokensPerSecond: 74,
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2024-04",
    releaseDate: "2025-04-14",
    lastUpdated: "2025-04-14",
    family: "gpt-mini",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-4.1-nano",
    description: "GPT-4.1 nano is the fastest and most affordable GPT-4.1 variant with 1M token context window. Knowledge cutoff: June 2024. Shut down October 23, 2026; use gpt-5.6-luna instead.",
    disabled: true,
    maxInputTokens: 1047576,
    maxOutputTokens: 32768,
    inputTokenCost: 0.1,
    cachedInputTokenCost: 0.025,
    outputTokenCost: 0.4,
    outputTokensPerSecond: 142,
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-04",
    releaseDate: "2025-04-14",
    lastUpdated: "2025-04-14",
    family: "gpt-nano",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5",
    description: "GPT-5 is a frontier reasoning model with 400K context window. Supports reasoning tokens. Knowledge cutoff: September 2024. Shuts down December 11, 2026 (announced 2026-06-11); migrate to gpt-6.2-sol.",
    disabled: true,
    maxInputTokens: 272000,
    maxOutputTokens: 128000,
    inputTokenCost: 1.25,
    cachedInputTokenCost: 0.125,
    outputTokenCost: 10,
    outputTokensPerSecond: 82,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-09-30",
    releaseDate: "2025-08-07",
    lastUpdated: "2025-08-07",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5-mini",
    description: "GPT-5 mini is a faster, more cost-efficient version of GPT-5 with 400K context window. Knowledge cutoff: May 2024. Shuts down December 11, 2026 (announced 2026-06-11); migrate to gpt-6.1-terra.",
    disabled: true,
    maxInputTokens: 272000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.25,
    cachedInputTokenCost: 0.025,
    outputTokenCost: 2,
    outputTokensPerSecond: 92,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-05-31",
    releaseDate: "2025-08-07",
    lastUpdated: "2025-08-07",
    family: "gpt-mini",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5-nano",
    description: "GPT-5 nano is the fastest and most affordable GPT-5 variant with 400K context window. Knowledge cutoff: May 2024. Shuts down December 11, 2026 (announced 2026-06-11); migrate to gpt-6-luna.",
    disabled: true,
    maxInputTokens: 272000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.05,
    cachedInputTokenCost: 0.005,
    outputTokenCost: 0.4,
    outputTokensPerSecond: 188,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-05-31",
    releaseDate: "2025-08-07",
    lastUpdated: "2025-08-07",
    family: "gpt-nano",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.1",
    description: "GPT-5.1 is the flagship model for coding and agentic tasks with configurable reasoning effort. 400K context window. Knowledge cutoff: September 2024. Scheduled shutdown April 1, 2027 (announced 2026-10-01); migrate to gpt-6.2-sol.",
    maxInputTokens: 400000,
    maxOutputTokens: 128000,
    inputTokenCost: 1.25,
    cachedInputTokenCost: 0.125,
    outputTokenCost: 10,
    outputTokensPerSecond: 83,
    reasoning: {
      levels: ["none", "low", "medium", "high"],
      defaultLevel: "none",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-09-30",
    releaseDate: "2025-11-13",
    lastUpdated: "2025-11-13",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.2",
    description: "GPT-5.2 is the flagship model for coding and agentic tasks across industries. 400K context window. Knowledge cutoff: August 2025.",
    maxInputTokens: 400000,
    maxOutputTokens: 128000,
    inputTokenCost: 1.75,
    cachedInputTokenCost: 0.175,
    outputTokenCost: 14,
    outputTokensPerSecond: 57,
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh"],
      defaultLevel: "none",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2025-12-11",
    lastUpdated: "2025-12-11",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.2-pro",
    description: "GPT-5.2 Pro uses more compute for complex reasoning tasks. 400K context window. Knowledge cutoff: August 2025.",
    maxInputTokens: 400000,
    maxOutputTokens: 128000,
    inputTokenCost: 21,
    outputTokenCost: 168,
    reasoning: {
      levels: ["medium", "high", "xhigh"],
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2025-12-11",
    lastUpdated: "2025-12-11",
    family: "gpt-pro",
    openWeights: false,
    structuredOutput: false,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-5.4",
    description: "GPT-5.4 is the most capable and efficient frontier model for complex professional work. 1M context window, state-of-the-art coding and tool use. Standard pricing for ≤272K tokens, 2x input/1.5x output for >272K. Knowledge cutoff: August 2025.",
    maxInputTokens: 1050000,
    maxOutputTokens: 128000,
    inputTokenCost: 2.5,
    cachedInputTokenCost: 0.25,
    outputTokenCost: 15,
    outputTokensPerSecond: 68,
    longContext: {
      inputTokenCost: 5,
      cachedInputTokenCost: 0.5,
      outputTokenCost: 22.5,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh"],
      defaultLevel: "none",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2026-03-05",
    lastUpdated: "2026-03-05",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.4-mini",
    description: "GPT-5.4 mini is the strongest mini model for coding, computer use, and subagents. 400K context window. Knowledge cutoff: August 2025.",
    maxInputTokens: 272000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.75,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 4.5,
    outputTokensPerSecond: 115,
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh"],
      defaultLevel: "none",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2026-03-17",
    lastUpdated: "2026-03-17",
    family: "gpt-mini",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.4-nano",
    description: "GPT-5.4 nano is the fastest and most affordable GPT-5.4 variant for classification, data extraction, ranking, and sub-agents. 400K context window. Knowledge cutoff: August 2025. Scheduled shutdown April 1, 2027 (announced 2026-10-01); migrate to gpt-6-luna.",
    maxInputTokens: 272000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.2,
    cachedInputTokenCost: 0.02,
    outputTokenCost: 1.25,
    outputTokensPerSecond: 102,
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh"],
      defaultLevel: "none",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2026-03-17",
    lastUpdated: "2026-03-17",
    family: "gpt-nano",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.4-pro",
    description: "GPT-5.4 Pro uses more compute for complex reasoning tasks. 1M context window. Standard pricing for ≤272K tokens. Knowledge cutoff: August 2025.",
    maxInputTokens: 1050000,
    maxOutputTokens: 128000,
    inputTokenCost: 30,
    outputTokenCost: 180,
    longContext: {
      inputTokenCost: 60,
      outputTokenCost: 270,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["medium", "high", "xhigh"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2026-03-05",
    lastUpdated: "2026-03-05",
    family: "gpt-pro",
    openWeights: false,
    structuredOutput: false,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-5.5",
    description: "GPT-5.5 is a new class of intelligence for coding and professional work. 1M context window. Standard pricing for ≤272K tokens, 2x input/1.5x output for >272K. Knowledge cutoff: December 2025.",
    maxInputTokens: 1050000,
    maxOutputTokens: 128000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    outputTokenCost: 30,
    outputTokensPerSecond: 74,
    longContext: {
      inputTokenCost: 10,
      cachedInputTokenCost: 1,
      outputTokenCost: 45,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-12-01",
    releaseDate: "2026-04-23",
    lastUpdated: "2026-04-23",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.5-pro",
    description: "GPT-5.5 Pro uses more compute for complex reasoning tasks. 1M context window. Knowledge cutoff: December 2025.",
    maxInputTokens: 1050000,
    maxOutputTokens: 128000,
    inputTokenCost: 30,
    outputTokenCost: 180,
    longContext: {
      inputTokenCost: 60,
      outputTokenCost: 270,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["medium", "high", "xhigh"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-12-01",
    releaseDate: "2026-04-23",
    lastUpdated: "2026-04-23",
    family: "gpt-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-6-astra",
    description: "GPT-6 Astra is OpenAI's most capable model, built for the hardest end-to-end work: complex reasoning, coding, computer use, research, and document creation. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($12.50/1M); 12-hour writes are $25/1M. Does not support custom temperature/top_p or logprobs. Chat Completions does not support function calling with this model; use the Responses API (openai-responses) for tools. Knowledge cutoff: April 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 10,
    cachedInputTokenCost: 1,
    cacheCreationInputTokenCost: 12.5,
    outputTokenCost: 50,
    outputTokensPerSecond: 44,
    longContext: {
      inputTokenCost: 20,
      cachedInputTokenCost: 2,
      cacheCreationInputTokenCost: 25,
      outputTokenCost: 75,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-04-30",
    releaseDate: "2026-09-03",
    lastUpdated: "2026-09-03",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-6.1-sol",
    description: "GPT-6.1 Sol (released 2026-09-29) replaced gpt-6-sol in OpenAI's flagship lineup at the same per-token price, and has since been superseded by gpt-6.2-sol; cache reads are 0.05x input ($0.10/1M) instead of 0.1x. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Reasoning cannot be set to none. Cataloged under openai-responses because tool calling requires the Responses API (Chat Completions works only without tools). Knowledge cutoff: April 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.1,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 10,
    outputTokensPerSecond: 52,
    longContext: {
      inputTokenCost: 4,
      cachedInputTokenCost: 0.2,
      cacheCreationInputTokenCost: 5,
      outputTokenCost: 15,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-04-30",
    releaseDate: "2026-09-29",
    lastUpdated: "2026-09-29",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-6.1-terra",
    description: "GPT-6.1 Terra (released 2026-10-26) is a fast, efficient model for visual reasoning, precise computer use, and clear, natural writing. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($1.25/1M); 12-hour writes are $2.50/1M. Cataloged under openai-responses because tool calling requires the Responses API (Chat Completions works only without tools). Knowledge cutoff: June 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 1,
    cachedInputTokenCost: 0.05,
    cacheCreationInputTokenCost: 1.25,
    outputTokenCost: 5,
    outputTokensPerSecond: 62,
    longContext: {
      inputTokenCost: 2,
      cachedInputTokenCost: 0.1,
      cacheCreationInputTokenCost: 2.5,
      outputTokenCost: 7.5,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-06-01",
    releaseDate: "2026-10-26",
    lastUpdated: "2026-10-26",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-6.3-astra",
    description: "GPT-6.3 Astra (released 2026-12-11) for complex coding, visual design, and research. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($10/1M); 12-hour writes are $20/1M. Reasoning effort low/medium/high/xhigh/max; `none` and `minimal` are not supported, and there is no pro mode. The model also accepts audio input, which smoltalk does not send through the Responses API. Cataloged under openai-responses, like the other Astra models, because tool calling requires the Responses API. Knowledge cutoff: May 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 8,
    cachedInputTokenCost: 0.4,
    cacheCreationInputTokenCost: 10,
    outputTokenCost: 40,
    outputTokensPerSecond: 58,
    longContext: {
      inputTokenCost: 16,
      cachedInputTokenCost: 0.8,
      cacheCreationInputTokenCost: 20,
      outputTokenCost: 60,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["low", "medium", "high", "xhigh", "max"],
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-05-18",
    releaseDate: "2026-12-11",
    lastUpdated: "2026-12-11",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    instructionsAfterInput: true,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-6.2-astra",
    description: "GPT-6.2 Astra (released 2026-11-17) for demanding reasoning and coding tasks. Superseded by gpt-6.3-astra at the same price; not deprecated. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($10/1M); 12-hour writes are $20/1M. Reasoning effort `none` is rejected; OpenAI recommends starting at `medium`. Levels checked against the API 2026-12-18. Omit temperature, top_p and logprobs. No Flex processing. Cataloged under openai-responses because tool calling requires the Responses API (Chat Completions works only without tools). Knowledge cutoff: May 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 8,
    cachedInputTokenCost: 0.4,
    cacheCreationInputTokenCost: 10,
    outputTokenCost: 40,
    outputTokensPerSecond: 41,
    longContext: {
      inputTokenCost: 16,
      cachedInputTokenCost: 0.8,
      cacheCreationInputTokenCost: 20,
      outputTokenCost: 60,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["low", "medium", "high", "xhigh", "max"],
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-05-18",
    releaseDate: "2026-11-17",
    lastUpdated: "2026-11-17",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    instructionsAfterInput: true,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-6.2-sol",
    description: "GPT-6.2 Sol (released 2026-11-17) for everyday coding and agent workflows. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($2.50/1M); 12-hour writes are $5/1M. Reasoning effort `none` is rejected; OpenAI recommends starting at `medium`. Levels checked against the API 2026-12-18. Omit temperature, top_p and logprobs. No Flex processing. Cataloged under openai-responses because tool calling requires the Responses API (Chat Completions works only without tools). Knowledge cutoff: June 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.1,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 10,
    outputTokensPerSecond: 58,
    longContext: {
      inputTokenCost: 4,
      cachedInputTokenCost: 0.2,
      cacheCreationInputTokenCost: 5,
      outputTokenCost: 15,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["low", "medium", "high", "xhigh", "max"],
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-06-01",
    releaseDate: "2026-11-17",
    lastUpdated: "2026-11-17",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    instructionsAfterInput: true,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-6-sol",
    description: "GPT-6 Sol balances capability and cost in the GPT-6 family. Superseded by gpt-6.1-sol (same price, cheaper cache reads); not deprecated. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($2.50/1M); 12-hour writes are $5/1M. On Chat Completions, function calling works only with reasoning effort `none`; use the Responses API (openai-responses) for tools at other efforts. Knowledge cutoff: April 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.2,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 10,
    outputTokensPerSecond: 120,
    longContext: {
      inputTokenCost: 4,
      cachedInputTokenCost: 0.4,
      cacheCreationInputTokenCost: 5,
      outputTokenCost: 15.0,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-04-20",
    releaseDate: "2026-09-22",
    lastUpdated: "2026-09-22",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-6-luna",
    description: "GPT-6 Luna is the fast, most affordable member of the GPT-6 family. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K input tokens; prompts above that are billed at 2x input/cache and 1.5x output for the whole request. Cache writes are priced at the 30-minute tier ($0.125/1M); 12-hour writes are $0.25/1M. On Chat Completions, function calling works only with reasoning effort `none`; use the Responses API (openai-responses) for tools at other efforts. Knowledge cutoff: May 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.1,
    cachedInputTokenCost: 0.01,
    cacheCreationInputTokenCost: 0.125,
    outputTokenCost: 0.5,
    outputTokensPerSecond: 118,
    longContext: {
      inputTokenCost: 0.2,
      cachedInputTokenCost: 0.02,
      cacheCreationInputTokenCost: 0.25,
      outputTokenCost: 0.75,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2026-05-18",
    releaseDate: "2026-09-22",
    lastUpdated: "2026-09-22",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.6-sol",
    description: "GPT-5.6 Sol is the flagship model of the GPT-5.6 family for the most complex coding and agentic tasks. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K tokens, 2x input/1.5x output for >272K. The August 21, 2026 promotional price cut ended November 30, 2026, restoring $5 input / $30 output per 1M. Cache writes are priced at the 30-minute tier (1.25x input, $6.25/1M); 12-hour writes are $12.50/1M. Knowledge cutoff: February 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    cacheCreationInputTokenCost: 6.25,
    outputTokenCost: 30,
    outputTokensPerSecond: 109,
    longContext: {
      inputTokenCost: 10,
      cachedInputTokenCost: 1,
      cacheCreationInputTokenCost: 12.5,
      outputTokenCost: 45,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-02-16",
    releaseDate: "2026-07-09",
    lastUpdated: "2026-07-09",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.6-terra",
    description: "GPT-5.6 Terra balances capability and cost. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K tokens, 2x input/1.5x output for >272K. Reflects the July 30, 2026 price cut. Cache writes are priced at the 30-minute tier ($2.50/1M); 12-hour writes are $5/1M. Knowledge cutoff: February 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.2,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 12,
    outputTokensPerSecond: 96,
    longContext: {
      inputTokenCost: 4,
      cachedInputTokenCost: 0.4,
      cacheCreationInputTokenCost: 5,
      outputTokenCost: 18,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-02-16",
    releaseDate: "2026-07-09",
    lastUpdated: "2026-07-09",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gpt-5.6-luna",
    description: "GPT-5.6 Luna is the fast, most affordable member of the GPT-5.6 family. 1M context window (maximum input 922K tokens). Standard pricing for ≤272K tokens, 2x input/1.5x output for >272K. Reflects the July 30, 2026 price cut (input/output down ~80%). Cache writes are priced at the 30-minute tier ($0.25/1M); 12-hour writes are $0.50/1M. Knowledge cutoff: February 2026.",
    maxInputTokens: 922000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.2,
    cachedInputTokenCost: 0.02,
    cacheCreationInputTokenCost: 0.25,
    outputTokenCost: 1.2,
    outputTokensPerSecond: 102,
    longContext: {
      inputTokenCost: 0.4,
      cachedInputTokenCost: 0.04,
      cacheCreationInputTokenCost: 0.5,
      outputTokenCost: 1.8,
      thresholdTokens: 272000,
    },
    reasoning: {
      levels: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-02-16",
    releaseDate: "2026-07-09",
    lastUpdated: "2026-07-09",
    family: "gpt",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai",
  },
  {
    type: "text",
    modelName: "gemini-4-argon",
    description: "DEPRECATED December 1, 2026: since December 15, 2026, requests route to gemini-4-carbon at the same rates, and new projects cannot call it. GA October 13, 2026. 1M context window (a unified input and output limit), 64K output per synchronous request by default (up to 1,048,576 with long decode); maxInputTokens leaves room for a full 64K output. $4.00 input (all modalities) / $20.00 output / $0.20 cache read per 1M since December 1, 2026. Implicit caching only; explicit caching is not supported. No long-context tier. Thinking levels low/medium/high — `minimal` and `thinking_budget` return a 400. temperature/top_p/top_k are ignored.",
    disabled: true,
    maxInputTokens: 983040,
    maxOutputTokens: 65536,
    inputTokenCost: 4,
    cachedInputTokenCost: 0.2,
    outputTokenCost: 20,
    outputTokensPerSecond: 68,
    inputAudioTokenCost: 4,
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-10-13",
    lastUpdated: "2026-10-13",
    family: "gemini-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-4-carbon",
    description: "Google's most capable reasoning model (GA November 10, 2026). 1M context window (a unified input and output limit), 64K output per synchronous request by default (up to 1,048,576 with long decode); maxInputTokens leaves room for a full 64K output. $4.00 input (all modalities) / $20.00 output / $0.20 cache read per 1M since December 1, 2026. Paid tier only. Implicit caching only; explicit caching is not supported. From January 12, 2027, cache writes cost 1.25x the input rate. No long-context tier. Thinking levels low/medium/high (default medium) — `minimal` is not supported. temperature/top_p/top_k are ignored.",
    maxInputTokens: 983040,
    maxOutputTokens: 65536,
    inputTokenCost: 4,
    cachedInputTokenCost: 0.2,
    outputTokenCost: 20,
    outputTokensPerSecond: 58,
    inputAudioTokenCost: 4,
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-11-10",
    lastUpdated: "2026-11-10",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-4-neon",
    description: "Gemini 4 Neon (GA November 18, 2026). 1M context window (a unified input and output limit), 64K output per synchronous request by default (up to 1,048,576 with long decode); maxInputTokens leaves room for a full 64K output. $3.00 input (all modalities) / $15.00 output / $0.15 cache read per 1M, flat across the full context window; no introductory price. Paid tier only. Implicit caching only; explicit caching is not supported. From January 12, 2027, cache writes cost 1.25x the input rate. Thinking levels low/medium/high/xhigh (default high) — `minimal` returns an error. Out-of-range temperature/top_p/top_k return a 400; in-range values are ignored.",
    maxInputTokens: 983040,
    maxOutputTokens: 65536,
    outputTokensPerSecond: 99,
    inputTokenCost: 3,
    cachedInputTokenCost: 0.15,
    outputTokenCost: 15,
    inputAudioTokenCost: 3,
    reasoning: {
      levels: ["low", "medium", "high", "xhigh"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-11-18",
    lastUpdated: "2026-11-18",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-helium",
    description: "Gemini Helium (GA December 18, 2026), Google's fast, efficient model for high-volume workloads, parallel subagents, computer use and coding. Succeeds gemini-4-hydrogen at the same price. 1M context window (a unified input and output limit), 64K output per request by default (up to 1,048,576 with background execution); maxInputTokens leaves room for a full 64K output. $1.50 input (all modalities) / $7.50 output / $0.075 cache read per 1M; no long-context tier. Has a free tier. Implicit caching only; explicit caching is not supported. From January 12, 2027, cache writes on Gemini 4 models cost 1.25x the input rate. Thinking levels minimal/low/medium/high/xhigh (default high). Out-of-range temperature/top_p return a 400; in-range values are ignored. PDFs are sent as page images only by default.",
    maxInputTokens: 983040,
    maxOutputTokens: 65536,
    inputTokenCost: 1.5,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 7.5,
    outputTokensPerSecond: 234,
    inputAudioTokenCost: 1.5,
    reasoning: {
      levels: ["minimal", "low", "medium", "high", "xhigh"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    releaseDate: "2026-12-18",
    lastUpdated: "2026-12-18",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-4-hydrogen",
    description: "Gemini 4 Hydrogen (GA November 12, 2026). Succeeded by gemini-helium at the same price; not deprecated. 1M context window (a unified input and output limit), 64K output per synchronous request by default (up to 1,048,576 with long decode); maxInputTokens leaves room for a full 64K output. $1.50 input (all modalities) / $7.50 output / $0.075 cache read per 1M; no long-context tier. Has a free tier. Implicit caching only; explicit caching is not supported. From January 12, 2027, cache writes cost 1.25x the input rate. Thinking levels low/medium/high/xhigh (default high) — `minimal` returns an error. Out-of-range temperature/top_p/top_k return a 400; in-range values are ignored.",
    maxInputTokens: 983040,
    maxOutputTokens: 65536,
    inputTokenCost: 1.5,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 7.5,
    outputTokensPerSecond: 164,
    inputAudioTokenCost: 1.5,
    reasoning: {
      levels: ["low", "medium", "high", "xhigh"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-11-12",
    lastUpdated: "2026-11-12",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.1-pro-preview",
    description: "Latest Gemini 3.1 Pro with 1M context window and 64K output. Standard pricing for ≤200k tokens ($2.00 input/$12.00 output), higher rates for >200k tokens ($4.00 input/$18.00 output). Released Feb 2026.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.2,
    outputTokenCost: 12,
    outputTokensPerSecond: 110,
    longContext: {
      inputTokenCost: 4,
      cachedInputTokenCost: 0.4,
      outputTokenCost: 18,
      thresholdTokens: 200000,
    },
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2026-02-19",
    lastUpdated: "2026-02-19",
    family: "gemini-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3-pro-preview",
    description: "DEPRECATED: Shut down March 9, 2026. Use gemini-3.1-pro-preview instead.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.2,
    outputTokenCost: 12,
    longContext: {
      inputTokenCost: 4,
      cachedInputTokenCost: 0.4,
      outputTokenCost: 18,
      thresholdTokens: 200000,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2025-11-18",
    lastUpdated: "2025-11-18",
    family: "gemini-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.8-flash",
    description: "Google's most intelligent Flash model (GA September 2, 2026), built on Gemini 3.7 Flash and engineered for long-horizon software engineering, autonomous agents, and complex enterprise workflows. 1M context window, 64K output. Introductory pricing $0.75 input (all modalities, including audio) / $3.75 output / $0.075 cache read per 1M through December 31, 2026 ($1.50 / $7.50 / $0.15 from January 1, 2027, recorded in priceChange). Thinking levels low/medium/high — `minimal` returns an error.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.75,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 3.75,
    outputTokensPerSecond: 112,
    inputAudioTokenCost: 0.75,
    priceChange: {
      date: "2027-01-01",
      inputTokenCost: 1.5,
      cachedInputTokenCost: 0.15,
      outputTokenCost: 7.5,
      inputAudioTokenCost: 1.5,
    },
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-09-02",
    lastUpdated: "2026-09-02",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.7-flash",
    description: "DEPRECATED October 8, 2026: requests to gemini-3.7-flash are now routed to gemini-3.8-flash (same price); no shutdown date announced. Gemini 3.7 Flash (GA August 13, 2026) for complex coding, agentic workflows, and reliable multi-step execution. 1M context window, 64K output. Introductory pricing $0.75 input (all modalities, including audio) / $3.75 output / $0.075 cache read per 1M through December 31, 2026 ($1.50 / $7.50 / $0.15 from January 1, 2027, recorded in priceChange). Thinking levels low/medium/high — `minimal` returns an error.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.75,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 3.75,
    outputTokensPerSecond: 272,
    inputAudioTokenCost: 0.75,
    priceChange: {
      date: "2027-01-01",
      inputTokenCost: 1.5,
      cachedInputTokenCost: 0.15,
      outputTokenCost: 7.5,
      inputAudioTokenCost: 1.5,
    },
    reasoning: {
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-08-13",
    lastUpdated: "2026-08-13",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.6-flash",
    description: "Gemini 3.6 Flash (GA July 21, 2026), balancing speed and multimodal capabilities across general agentic and everyday tasks. Superseded by gemini-3.7-flash / gemini-3.8-flash. 1M context window, 64K output. Introductory pricing $0.75 input (all modalities, including audio) / $3.75 output / $0.075 cache read per 1M through December 31, 2026 ($1.50 / $7.50 / $0.15 from January 1, 2027, recorded in priceChange).",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.75,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 3.75,
    outputTokensPerSecond: 190,
    inputAudioTokenCost: 0.75,
    priceChange: {
      date: "2027-01-01",
      inputTokenCost: 1.5,
      cachedInputTokenCost: 0.15,
      outputTokenCost: 7.5,
      inputAudioTokenCost: 1.5,
    },
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-03",
    releaseDate: "2026-07-21",
    lastUpdated: "2026-07-21",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.5-flash",
    description: "DEPRECATED October 8, 2026: requests to gemini-3.5-flash are now routed to gemini-3.6-flash. Its own rates ($1.50 input / $9.00 output per 1M) are no longer on Google's pricing page, and Google doesn't say which rates routed requests bill at, so no cost fields are recorded and cost estimates are omitted. Gemini 3.5 Flash (GA May 2026). Outperforms Gemini 3.1 Pro on coding and agentic suites at 4x the speed. 1M context window, 64K output.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    outputTokensPerSecond: 211,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2026-05-19",
    lastUpdated: "2026-05-19",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3-flash-preview",
    description: "Gemini 3 Flash preview. Superseded by gemini-3.6-flash (Google's named replacement); no shutdown date announced. 1M context window and 64K output. Optimized for agentic workflows and coding.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.5,
    cachedInputTokenCost: 0.05,
    outputTokenCost: 3,
    outputTokensPerSecond: 192,
    inputAudioTokenCost: 1,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2025-12-17",
    lastUpdated: "2025-12-17",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.5-flash-lite",
    description: "Most cost-effective Gemini model (GA July 21, 2026). Supersedes gemini-3.1-flash-lite. Built for high-volume, low-reasoning work (search, document processing, translation). Thinking support, 1M context window, 64K output.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.3,
    cachedInputTokenCost: 0.03,
    outputTokenCost: 2.5,
    outputTokensPerSecond: 296,
    inputAudioTokenCost: 0.3,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "minimal",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2026-07-21",
    lastUpdated: "2026-07-21",
    family: "gemini-flash-lite",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.1-flash-lite",
    description: "Cost-effective Gemini 3.1 model (GA). Superseded by gemini-3.5-flash-lite; scheduled shutdown May 7, 2027. Thinking support, 1M context window, 64K output. 2.5x faster TTFA and 45% faster output than 2.5 Flash.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.25,
    cachedInputTokenCost: 0.025,
    outputTokenCost: 1.5,
    outputTokensPerSecond: 316,
    inputAudioTokenCost: 0.5,
    reasoning: {
      levels: ["minimal", "low", "medium", "high"],
      defaultLevel: "minimal",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2026-05-07",
    lastUpdated: "2026-05-07",
    family: "gemini-flash-lite",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-3.1-flash-lite-preview",
    description: "DEPRECATED: Preview version, shut down May 25, 2026. Use gemini-3.1-flash-lite instead.",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.25,
    cachedInputTokenCost: 0.025,
    outputTokenCost: 1.5,
    inputAudioTokenCost: 0.5,
    modalities: {
      input: ["text", "image", "video", "audio", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2026-03-03",
    lastUpdated: "2026-03-03",
    family: "gemini-flash-lite",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-2.5-pro",
    description: "DEPRECATED: since December 1, 2026, requests to gemini-2.5-pro are routed to gemini-3.8-flash and billed at its rates, with breaking changes (function calling, thought_signature validation, removed sampling parameters). Introductory pricing $0.75 input (all modalities) / $3.75 output / $0.075 cache read per 1M through December 31, 2026 ($1.50 / $7.50 / $0.15 from January 1, 2027, recorded in priceChange). No long-context tier. Call gemini-3.8-flash directly.",
    disabled: true,
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.75,
    cachedInputTokenCost: 0.075,
    outputTokenCost: 3.75,
    outputTokensPerSecond: 118,
    inputAudioTokenCost: 0.75,
    priceChange: {
      date: "2027-01-01",
      inputTokenCost: 1.5,
      cachedInputTokenCost: 0.15,
      outputTokenCost: 7.5,
      inputAudioTokenCost: 1.5,
    },
    reasoning: {
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2025-06-17",
    lastUpdated: "2025-06-17",
    family: "gemini-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-2.5-flash",
    description: "Balanced Gemini 2.5 model with excellent performance-to-cost ratio. Lightning-fast with controllable thinking budgets. 1M context window. Context caching available for up to 75% cost reduction. DEPRECATED: since December 1, 2026, requests to gemini-2.5-flash are routed to gemini-3.5-flash-lite and billed at its rates ($0.30 input, audio included / $2.50 output / $0.03 cache read per 1M).",
    disabled: true,
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.3,
    cachedInputTokenCost: 0.03,
    outputTokenCost: 2.5,
    outputTokensPerSecond: 208,
    inputAudioTokenCost: 0.3,
    reasoning: {
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    },
    // Audio-input (transcription) constraints. maxBytes is a conservative raw cap
    // leaving room for base64 expansion + instructions under Gemini's 20 MB total
    // inline request limit; the client also checks the encoded request size.
    supportedMimeTypes: ["audio/wav", "audio/mpeg", "audio/aac", "audio/ogg", "audio/flac", "audio/aiff"],
    maxBytes: 14_000_000,
    knowledge: "2025-01",
    releaseDate: "2025-06-17",
    lastUpdated: "2025-06-17",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-2.5-flash-lite",
    description: "Most cost-effective Gemini 2.5 option for high-throughput applications. 1M context window. Since September 18, 2026, access is limited to projects that have used it before (not deprecated; served until further notice).",
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    inputTokenCost: 0.1,
    cachedInputTokenCost: 0.01,
    outputTokenCost: 0.4,
    outputTokensPerSecond: 353,
    inputAudioTokenCost: 0.3,
    reasoning: {
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2025-06-17",
    lastUpdated: "2025-06-17",
    family: "gemini-flash-lite",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-2.0-flash",
    description: "Workhorse model for all daily tasks. Strong overall performance and supports real-time streaming Live API. 1M context window. RETIRED: Shut down June 1, 2026. Use gemini-3.6-flash instead.",
    maxInputTokens: 1048576,
    maxOutputTokens: 8192,
    inputTokenCost: 0.1,
    cachedInputTokenCost: 0.025,
    outputTokenCost: 0.4,
    outputTokensPerSecond: 213,
    modalities: {
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    },
    knowledge: "2024-06",
    releaseDate: "2024-12-11",
    lastUpdated: "2024-12-11",
    family: "gemini-flash",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-2.0-pro-exp-02-05",
    description: "Strongest model quality, especially for code & world knowledge; 2M long context. In private beta.",
    maxInputTokens: 2097152,
    maxOutputTokens: 8192,
    inputTokenCost: 0.5,
    outputTokenCost: 1.5,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-2.0-flash-lite",
    description: "Cost effective offering to support high throughput. RETIRED: Shut down June 1, 2026. Use gemini-3.1-flash-lite instead.",
    maxInputTokens: 1048576,
    maxOutputTokens: 8192,
    inputTokenCost: 0.075,
    outputTokenCost: 0.3,
    modalities: {
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    },
    knowledge: "2024-06",
    releaseDate: "2024-12-11",
    lastUpdated: "2024-12-11",
    family: "gemini-flash-lite",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: true,
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-1.5-flash",
    description: "RETIRED: No longer available. Use gemini-2.5-flash instead.",
    maxInputTokens: 1048576,
    maxOutputTokens: 8192,
    inputTokenCost: 0.01875,
    outputTokenCost: 0.075,
    outputTokensPerSecond: 178,
    costUnit: "characters",
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-1.5-pro",
    description: "RETIRED: No longer available. Use gemini-2.5-pro instead.",
    maxInputTokens: 2097152,
    maxOutputTokens: 8192,
    inputTokenCost: 0.3125,
    outputTokenCost: 1.25,
    outputTokensPerSecond: 59,
    costUnit: "characters",
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "gemini-1.0-pro",
    description: "RETIRED: No longer available. Use gemini-2.5-flash instead.",
    maxInputTokens: 32760,
    maxOutputTokens: 8192,
    inputTokenCost: 0.125,
    outputTokenCost: 0.375,
    costUnit: "characters",
    disabled: true,
    provider: "google",
  },
  {
    type: "text",
    modelName: "claude-opus-5-6",
    description: "Anthropic's recommended default model (released 2026-12-21), for long-running agentic coding and knowledge work. Supersedes claude-opus-5-5 at the same price. Cache reads are 0.05x base input ($0.20/MTok) rather than the standard 0.1x. Adaptive thinking is always on (`disabled` and `budget_tokens` return a 400) and defaults to effort `medium`; thinking text is omitted unless requested. Forced tool use (tool_choice any/tool), temperature/top_p/top_k and assistant prefill return a 400. A request that sends thinking blocks back returns a 400 if the system prompt, tools or messages before them changed. Structured outputs can end with the stop reason `schema_enforcement_failed`. Requires 30-day data retention unless the organization is eligible for zero data retention. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 4,
    cachedInputTokenCost: 0.2,
    cacheCreationInputTokenCost: 5,
    outputTokenCost: 20,
    outputTokensPerSecond: 129,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-10",
    releaseDate: "2026-12-21",
    lastUpdated: "2026-12-21",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: false,
    forcedToolUse: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-opus-5-5",
    description: "Previous Opus-tier model (released 2026-09-22), superseded by claude-opus-5-6 at the same price; not deprecated, and has no data retention requirement. Cache reads are 0.05x base input ($0.20/MTok) rather than the standard 0.1x. Adaptive thinking is always on (cannot be disabled — `disabled` or `budget_tokens` returns a 400) and defaults to effort `medium`; thinking text is omitted unless requested. Forced tool use (tool_choice any/tool) returns a 400. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 4,
    cachedInputTokenCost: 0.2,
    cacheCreationInputTokenCost: 5,
    outputTokenCost: 20,
    outputTokensPerSecond: 105,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-06",
    releaseDate: "2026-09-22",
    lastUpdated: "2026-09-22",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: false,
    forcedToolUse: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-fable-5-2",
    description: "Anthropic's most capable widely released model (released 2026-11-09), for the most demanding reasoning and long-horizon agentic work (claude-opus-5-6 is the recommended default for everything else). Successor to claude-fable-5-1 at a lower price ($8/$40 vs $10/$50); cache reads stay at 0.025x base input ($0.20/MTok). Adaptive thinking is always on (`disabled`, `between_tools` and `budget_tokens` return a 400) and defaults to effort `high`; the raw chain of thought is never returned, and thinking text is omitted unless `display: \"summarized\"` is requested. Forced tool use (tool_choice any/tool) and temperature/top_p/top_k return a 400. Requires 30-day data retention (not available under zero data retention). 1M context window at standard pricing, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 8,
    cachedInputTokenCost: 0.2,
    cacheCreationInputTokenCost: 10,
    outputTokenCost: 40,
    outputTokensPerSecond: 109,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-06",
    releaseDate: "2026-11-09",
    lastUpdated: "2026-11-09",
    family: "claude-fable",
    openWeights: false,
    temperatureSupported: false,
    forcedToolUse: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-fable-5-1",
    description: "Legacy Fable model, superseded by claude-fable-5-2 (released 2026-11-09), which is cheaper at $8/$40. For the most demanding reasoning and long-horizon agentic work. Successor to claude-fable-5 in the same tier at the same per-token price, but cache reads are 0.025x base input ($0.25/MTok) rather than the standard 0.1x. Thinking is always on (cannot be disabled); the raw chain of thought is never returned. Forced tool use (tool_choice any/tool) returns a 400. Requires 30-day data retention (not available under zero data retention). 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 10,
    cachedInputTokenCost: 0.25,
    cacheCreationInputTokenCost: 12.5,
    outputTokenCost: 50,
    outputTokensPerSecond: 84,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-06",
    releaseDate: "2026-09-01",
    lastUpdated: "2026-09-01",
    family: "claude-fable",
    openWeights: false,
    temperatureSupported: false,
    forcedToolUse: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-opus-5",
    description: "Legacy Opus-tier model, superseded by claude-opus-5-6 (which is cheaper at $4/$20). Strong on deep reasoning, agentic and long-horizon work. Thinking is on by default; it can be disabled only at effort `high` or below (xhigh/max return a 400). 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    cacheCreationInputTokenCost: 6.25,
    outputTokenCost: 25,
    outputTokensPerSecond: 80,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-05",
    releaseDate: "2026-07-24",
    lastUpdated: "2026-07-24",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-fable-5",
    description: "Previous-generation Fable model, superseded by claude-fable-5-2 (cheaper at $8/$40, with $0.20/MTok cache reads). Thinking is always on (cannot be disabled); the raw chain of thought is never returned. Requires 30-day data retention (not available under zero data retention). 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 10,
    cachedInputTokenCost: 1,
    cacheCreationInputTokenCost: 12.5,
    outputTokenCost: 50,
    outputTokensPerSecond: 88,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-01",
    releaseDate: "2026-06-09",
    lastUpdated: "2026-06-09",
    family: "claude-fable",
    openWeights: false,
    temperatureSupported: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-opus-4-8",
    description: "Claude Opus 4.8 — legacy model; prefer claude-opus-5-6. Same per-token pricing as Opus 4.7 with improved tool-use efficiency (~290 tokens for tool-use system prompt vs 675 on 4.7). Adaptive thinking is off by default. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    cacheCreationInputTokenCost: 6.25,
    outputTokenCost: 25,
    outputTokensPerSecond: 84,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-01",
    releaseDate: "2026-05-28",
    lastUpdated: "2026-05-28",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-opus-4-7",
    description: "Claude Opus 4.7 — legacy model; prefer claude-opus-5-6. Complex reasoning and agentic coding. Features Adaptive Thinking that auto-tunes reasoning compute per request. 1M context window, 128K max output. Knowledge cutoff: January 2026.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    cacheCreationInputTokenCost: 6.25,
    outputTokenCost: 25,
    outputTokensPerSecond: 79,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-01-31",
    releaseDate: "2026-04-16",
    lastUpdated: "2026-04-16",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-opus-4-6",
    description: "Claude Opus 4.6 — legacy model. Use claude-opus-5-6 instead. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    cacheCreationInputTokenCost: 6.25,
    outputTokenCost: 25,
    outputTokensPerSecond: 51,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "max"],
      defaultLevel: "high",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-05-31",
    releaseDate: "2026-02-05",
    lastUpdated: "2026-03-13",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-sonnet-5-6",
    description: "Current Sonnet-tier model (released 2026-12-21), superseding claude-sonnet-5-5 at the same price. Adaptive thinking is always on and defaults to effort `medium` (`high` on Sonnet 5.5); `disabled`, `between_tools` and `budget_tokens` return a 400. Thinking text is omitted unless requested. Forced tool use (tool_choice any/tool), temperature/top_p/top_k and assistant prefill return a 400. A request that sends thinking blocks back returns a 400 if the system prompt, tools or messages before them changed. Structured outputs can end with the stop reason `schema_enforcement_failed`. Cache reads are 0.05x base input ($0.10/MTok) rather than the standard 0.1x. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.1,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 10,
    outputTokensPerSecond: 169,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-10",
    releaseDate: "2026-12-21",
    lastUpdated: "2026-12-21",
    family: "claude-sonnet",
    openWeights: false,
    temperatureSupported: false,
    forcedToolUse: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-sonnet-5-5",
    description: "Previous Sonnet-tier model (released 2026-09-28), superseded by claude-sonnet-5-6 at the same price; not deprecated. Adaptive thinking is always on and defaults to effort `high`; `thinking: {type: \"disabled\"}` and `budget_tokens` return a 400. The lowest setting is `thinking: {type: \"between_tools\"}` (low/medium/high effort only), which skips up-front thinking but still emits short thinking blocks between tool calls. Thinking text is omitted unless requested. Forced tool use (tool_choice any/tool) and non-default temperature/top_p/top_k return a 400. Same tokenizer as Sonnet 5. Cache reads are 0.05x base input ($0.10/MTok) rather than the standard 0.1x. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.1,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 10,
    outputTokensPerSecond: 137,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-06",
    releaseDate: "2026-09-28",
    lastUpdated: "2026-09-28",
    family: "claude-sonnet",
    openWeights: false,
    temperatureSupported: false,
    forcedToolUse: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-sonnet-5",
    description: "Legacy Sonnet-tier model, superseded by claude-sonnet-5-6 at the same price. Near-Opus quality on coding and agentic work. Adaptive thinking on by default; supports the full low/medium/high/xhigh/max effort range. New tokenizer (~30% more tokens for the same text vs Sonnet 4.6). The $2/$10 per MTok launch rate is now the standard price — the increase to $3/$15 scheduled for 2026-09-01 was cancelled. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 2,
    cachedInputTokenCost: 0.2,
    cacheCreationInputTokenCost: 2.5,
    outputTokenCost: 10,
    outputTokensPerSecond: 105,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "high",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-01",
    releaseDate: "2026-06-30",
    lastUpdated: "2026-06-30",
    family: "claude-sonnet",
    openWeights: false,
    temperatureSupported: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-sonnet-4-6",
    description: "Claude Sonnet 4.6 — legacy model. Use claude-sonnet-5-6 instead. 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 3,
    cachedInputTokenCost: 0.3,
    cacheCreationInputTokenCost: 3.75,
    outputTokenCost: 15,
    outputTokensPerSecond: 56,
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "max"],
      defaultLevel: "high",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-08-31",
    releaseDate: "2026-02-17",
    lastUpdated: "2026-03-13",
    family: "claude-sonnet",
    openWeights: false,
    temperatureSupported: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-haiku-5-5",
    description: "Current Haiku-tier model (released 2026-10-07), Anthropic's fastest and cheapest. Prompts over 100K input tokens (cache reads and writes included) are billed at 5x for the whole request: $0.50 input / $0.05 cache read / $0.625 5-minute cache write / $2.50 output per MTok. Adaptive thinking on by default (effort `medium`); it can be disabled only at effort `high` or below (xhigh/max return a 400), and `budget_tokens` returns a 400. Thinking text is omitted unless `display: \"summarized\"` is requested. Supports forced tool use. Assistant prefill and non-default temperature/top_p/top_k return a 400. Uses the newer tokenizer (~30% more tokens than Haiku 4.5). 1M context window, 128K max output.",
    maxInputTokens: 1000000,
    maxOutputTokens: 128000,
    inputTokenCost: 0.1,
    cachedInputTokenCost: 0.01,
    cacheCreationInputTokenCost: 0.125,
    outputTokenCost: 0.5,
    outputTokensPerSecond: 227,
    longContext: {
      inputTokenCost: 0.5,
      cachedInputTokenCost: 0.05,
      cacheCreationInputTokenCost: 0.625,
      outputTokenCost: 2.5,
      thresholdTokens: 100000,
    },
    reasoning: {
      thinkingStyle: "adaptive",
      levels: ["low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2026-06",
    releaseDate: "2026-10-07",
    lastUpdated: "2026-10-07",
    family: "claude-haiku",
    openWeights: false,
    temperatureSupported: false,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-haiku-4-5-20251001",
    description: "Claude Haiku 4.5 — legacy model. Use claude-haiku-5-5 instead. 200K context window, 64K max output.",
    maxInputTokens: 200000,
    maxOutputTokens: 64000,
    inputTokenCost: 1,
    cachedInputTokenCost: 0.1,
    cacheCreationInputTokenCost: 1.25,
    outputTokenCost: 5,
    outputTokensPerSecond: 111,
    reasoning: {
      thinkingStyle: "budget",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-02-28",
    releaseDate: "2025-10-15",
    lastUpdated: "2025-10-15",
    family: "claude-haiku",
    openWeights: false,
    temperatureSupported: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-3-7-sonnet-latest",
    description: "Claude 3.7 Sonnet — retired 2026-02-19. Use claude-sonnet-5-6 instead.",
    maxInputTokens: 200000,
    maxOutputTokens: 8192,
    inputTokenCost: 3,
    outputTokenCost: 15,
    outputTokensPerSecond: 78,
    reasoning: {
      thinkingStyle: "budget",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    disabled: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-3-5-haiku-latest",
    description: "Claude 3.5 Haiku — legacy model. Use claude-haiku-4-5-20251001 instead.",
    maxInputTokens: 200000,
    maxOutputTokens: 8192,
    inputTokenCost: 0.8,
    outputTokenCost: 4,
    outputTokensPerSecond: 66,
    disabled: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-haiku-4-5",
    description: "Undated alias for claude-haiku-4-5-20251001. Legacy model; use claude-haiku-5-5 instead.",
    maxInputTokens: 200000,
    maxOutputTokens: 64000,
    inputTokenCost: 1,
    cachedInputTokenCost: 0.1,
    cacheCreationInputTokenCost: 1.25,
    outputTokenCost: 5,
    outputTokensPerSecond: 111,
    reasoning: {
      thinkingStyle: "budget",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-02-28",
    releaseDate: "2025-10-15",
    lastUpdated: "2025-10-15",
    family: "claude-haiku",
    openWeights: false,
    temperatureSupported: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-opus-4-5",
    description: "Claude Opus 4.5 — earlier Opus generation. Deprecated 2026-11-23; retires January 22, 2027. Migrate to claude-opus-5-6, or claude-opus-5-5 if you can't meet its data retention requirement. Supports the effort parameter alongside budget_tokens thinking.",
    maxInputTokens: 200000,
    maxOutputTokens: 64000,
    inputTokenCost: 5,
    cachedInputTokenCost: 0.5,
    cacheCreationInputTokenCost: 6.25,
    outputTokenCost: 25,
    outputTokensPerSecond: 65,
    reasoning: {
      thinkingStyle: "budget",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-05",
    releaseDate: "2025-11-24",
    lastUpdated: "2025-11-24",
    family: "claude-opus",
    openWeights: false,
    temperatureSupported: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "claude-sonnet-4-5",
    description: "Claude Sonnet 4.5 — earlier Sonnet generation. Retired November 30, 2026 on the Claude API (deprecated 2026-09-30). Use claude-sonnet-5-6.",
    disabled: true,
    maxInputTokens: 200000,
    maxOutputTokens: 64000,
    inputTokenCost: 3,
    cachedInputTokenCost: 0.3,
    cacheCreationInputTokenCost: 3.75,
    outputTokenCost: 15,
    outputTokensPerSecond: 64,
    reasoning: {
      thinkingStyle: "budget",
      canDisable: true,
      outputsThinking: true,
      outputsSignatures: true,
    },
    modalities: {
      input: ["text", "image", "pdf"],
      output: ["text"],
    },
    knowledge: "2025-01",
    releaseDate: "2025-09-29",
    lastUpdated: "2025-09-29",
    family: "claude-sonnet",
    openWeights: false,
    temperatureSupported: true,
    provider: "anthropic",
  },
  {
    type: "text",
    modelName: "gpt-5-pro",
    description: "GPT-5 Pro uses more compute for complex reasoning tasks. Available via the Responses API. Shuts down December 11, 2026 (announced 2026-06-11); migrate to gpt-6.2-sol with `reasoning.mode: pro` in the Responses API.",
    disabled: true,
    maxInputTokens: 400000,
    maxOutputTokens: 272000,
    inputTokenCost: 15,
    outputTokenCost: 120,
    reasoning: {
      levels: ["high"],
      defaultLevel: "high",
      canDisable: false,
      outputsThinking: false,
      outputsSignatures: false,
    },
    modalities: {
      input: ["text", "image"],
      output: ["text"],
    },
    knowledge: "2024-09-30",
    releaseDate: "2025-10-06",
    lastUpdated: "2025-10-06",
    family: "gpt-pro",
    openWeights: false,
    structuredOutput: true,
    temperatureSupported: false,
    provider: "openai-responses",
  },
  {
    type: "text",
    modelName: "gpt-audio-1.5",
    description: "OpenAI GA audio chat model (Chat Completions). Text+audio in, text+audio out.",
    provider: "openai",
    knowledge: "2024-09-30",
    modalities: { input: ["text", "audio"], output: ["text", "audio"] },
    inputTokenCost: 2.5,
    outputTokenCost: 10,
    inputAudioTokenCost: 32,
    outputAudioTokenCost: 64,
    maxInputTokens: 128000,
    maxOutputTokens: 16384,
  },
] as const;

export const imageModels = [
  {
    type: "image",
    modelName: "gpt-image-1",
    provider: "openai",
    description: "Shut down October 23, 2026; use gpt-image-2.5-sunburst or gpt-image-2.5-flare instead.",
    disabled: true,
    // Token-based pricing per https://platform.openai.com/docs/models/gpt-image-1
    inputTokenCost: 5,
    cachedInputTokenCost: 1.25,
    inputImageTokenCost: 10,
    outputImageTokenCost: 40,
    // Rough per-image fallback estimate when usage is unavailable.
    costPerImage: 0.25,
  },
  {
    type: "image",
    modelName: "gpt-image-2",
    provider: "openai",
    description: "GPT Image 2. Scheduled shutdown February 10, 2027 (announced 2026-11-10); migrate to gpt-image-2.6-sunburst or gpt-image-2.6-flare. Superseded by the gpt-image-2.5 and gpt-image-2.6 Sunburst/Flare models; OpenAI names gpt-image-2.6-sunburst and gpt-image-2.6-flare as the replacements for gpt-image-1-mini, gpt-image-1.5 and chatgpt-image-latest (those shut down 2026-12-01).",
    inputTokenCost: 5,
    cachedInputTokenCost: 1.25,
    inputImageTokenCost: 8,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gpt-image-2.5-sunburst",
    provider: "openai",
    description: "GPT Image 2.5 Sunburst (released 2026-09-08). Quality low/medium/high/xhigh/max/auto. Cached image input $2/1M; text output is not billed.",
    inputTokenCost: 5,
    cachedInputTokenCost: 1.25,
    inputImageTokenCost: 8,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gpt-image-2.5-flare",
    provider: "openai",
    description: "GPT Image 2.5 Flare (released 2026-09-08). Quality low/medium/high/xhigh/max/auto. Cached image input $2/1M; text output is not billed.",
    inputTokenCost: 5,
    cachedInputTokenCost: 1.25,
    inputImageTokenCost: 8,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gpt-image-2.6-sunburst",
    provider: "openai",
    description: "GPT Image 2.6 Sunburst (released 2026-11-04), for detailed visual work. Adds a `complexity` parameter (low/medium/high, default high, no extra fee), SVG and animated GIF output, and markup-guided editing. Image API only (v1/images/generations and v1/images/edits): not available through the Responses API image_generation tool or the Batch API. Cached image input $2/1M.",
    inputTokenCost: 5,
    cachedInputTokenCost: 1.25,
    inputImageTokenCost: 8,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gpt-image-2.6-flare",
    provider: "openai",
    description: "GPT Image 2.6 Flare (released 2026-11-04), for fast iteration. Adds a `complexity` parameter (low/medium/high, default high, no extra fee), SVG and animated GIF output, and markup-guided editing. Image API only (v1/images/generations and v1/images/edits): not available through the Responses API image_generation tool or the Batch API. Cached image input $2/1M.",
    inputTokenCost: 5,
    cachedInputTokenCost: 1.25,
    inputImageTokenCost: 8,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gemini-2.5-flash-image",
    provider: "google",
    description:
      "aka nano-banana (released October 2, 2025). Deprecated; scheduled shutdown March 15, 2027. Migrate to gemini-3.1-flash-lite-image. $0.039/image; text/image input $0.30/1M.",
    costPerImage: 0.039,
    inputTokenCost: 0.3,
  },
  {
    type: "image",
    modelName: "nano-banana-pro-preview",
    provider: "google",
    description:
      "Higher-tier nano-banana. Preview model.",
    costPerImage: 0.04,
  },
  {
    type: "image",
    modelName: "gemini-3-pro-image-preview",
    provider: "google",
    description:
      "DEPRECATED: Preview version, shut down June 25, 2026. Use gemini-3-pro-image instead.",
    costPerImage: 0.05,
    disabled: true,
  },
  {
    type: "image",
    modelName: "gemini-3-pro-image",
    provider: "google",
    description:
      "aka Nano Banana Pro (GA 2026-05-28). High-fidelity image generation with reasoning-enhanced composition. Supports legible text rendering, complex multi-turn editing, and character consistency using up to 14 reference inputs. $0.134/image at 1K or 2K, $0.24 at 4K; text/image input $2/1M, text/thinking output $12/1M, image output $120/1M.",
    costPerImage: 0.134,
    inputTokenCost: 2,
    outputTokenCost: 12,
    outputImageTokenCost: 120,
  },
  {
    type: "image",
    modelName: "gemini-3.1-flash-image-preview",
    provider: "google",
    description:
      "DEPRECATED: Preview version, shut down June 25, 2026. Use gemini-nano-banana-3 instead.",
    costPerImage: 0.067,
    disabled: true,
  },
  {
    type: "image",
    modelName: "gemini-3.1-flash-image",
    provider: "google",
    description:
      "Deprecated October 6, 2026 (no shutdown date announced); replaced by gemini-nano-banana-3. Fast image generation with Gemini 3.1 Flash (GA). Supports resolutions from 512px to 4096px. ~$0.045/image at 512px, $0.067 at 1K, $0.101 at 2K, $0.151 at 4K; text/image input $0.50/1M, text/thinking output $3/1M, image output $60/1M.",
    costPerImage: 0.067,
    inputTokenCost: 0.5,
    outputTokenCost: 3,
    outputImageTokenCost: 60,
  },
  {
    type: "image",
    modelName: "gemini-3.1-flash-lite-image",
    provider: "google",
    description:
      "aka Nano Banana 2 Lite (GA 2026-06-30). Fastest, most cost-effective Gemini image model (~4s generation). ~$0.0336/image at 1K; text/image/video input $0.25/1M, text/thinking output $1.50/1M, image output $30/1M.",
    costPerImage: 0.0336,
    inputTokenCost: 0.25,
    outputTokenCost: 1.5,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gemini-nano-banana-2.1",
    provider: "google",
    description:
      "Nano Banana 2.1 (GA 2026-10-06), replacing gemini-3.1-flash-image. Text, image, video and PDF in; image and text out. Thinking levels minimal/medium (default)/high. $0.0336/image at 1K, $0.0504 at 2K, $0.113 at 4K; input $1.50/1M, text/thinking output $7.50/1M, image output $30/1M. 131K input / 32K output tokens.",
    costPerImage: 0.0336,
    inputTokenCost: 1.5,
    outputTokenCost: 7.5,
    outputImageTokenCost: 30,
  },
  {
    type: "image",
    modelName: "gemini-nano-banana-3",
    provider: "google",
    description:
      "Nano Banana 3 (GA 2026-12-08). Text, image and video in; image and text out. Thinking levels minimal/medium (default)/high. $0.0336/image at 1K, $0.0504 at 2K, $0.113 at 4K, $0.3402 at 8K; input $1.50/1M, text/thinking output $7.50/1M, image output $30/1M. No context caching, function calling or structured output. 131K input / 65K output tokens.",
    costPerImage: 0.0336,
    inputTokenCost: 1.5,
    outputTokenCost: 7.5,
    outputImageTokenCost: 30,
  },
] as const;

export const embeddingsModels: EmbeddingsModel[] = [
  {
    type: "embeddings",
    modelName: "text-embedding-3-small",
    provider: "openai",
    tokenCost: 0.02,
  },
  {
    type: "embeddings",
    modelName: "text-embedding-3-large",
    provider: "openai",
    tokenCost: 0.13,
  },
  {
    type: "embeddings",
    modelName: "gemini-embedding-001",
    provider: "google",
    tokenCost: 0.15, // scheduled shutdown 2028-05-14; use gemini-embedding-2
  },
  {
    type: "embeddings",
    modelName: "gemini-embedding-2-preview",
    provider: "google",
    tokenCost: 0.2,
    disabled: true, // deprecated 2026-11-06; requests route to gemini-embedding-2 at its rates
  },
  {
    type: "embeddings",
    modelName: "gemini-embedding-2",
    provider: "google",
    tokenCost: 0.2,
  },
];

export const decisionModels: DecisionModel[] = [
  {
    type: "decision",
    modelName: "jev-latest",
    provider: "typesafe",
    description:
      "TypeSafe's System One model, currently pointing to jev-1.14. Answers yes/no, choice, and score questions about a state with calibrated probabilities. Does not generate text. No limit on question count; a request (state plus questions) must fit in 64K tokens, 32K per question.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "jev-preview",
    provider: "typesafe",
    description:
      "TypeSafe's preview alias, currently pointing to jev-1.16. Introductory price of $0.021 per 1M input tokens through December 31, 2026 (UTC); $0.042 from January 1, 2027.",
    inputTokenCost: 0.021,
    priceChange: { date: "2027-01-01", inputTokenCost: 0.042 },
  },
  {
    type: "decision",
    modelName: "jev-1.16",
    provider: "typesafe",
    description:
      "Jev 1.16 (released 2026-12-16) through the TypeSafe decision protocol, supported until at least December 16, 2028. jev-latest still points to jev-1.14. No limit on question count; a request must fit in 64K tokens, 32K per question. Introductory price of $0.021 per 1M input tokens through December 31, 2026 (UTC); $0.042 from January 1, 2027.",
    inputTokenCost: 0.021,
    priceChange: { date: "2027-01-01", inputTokenCost: 0.042 },
  },
  {
    type: "decision",
    modelName: "jev-1.14",
    provider: "typesafe",
    description:
      "Jev 1.14 (released 2026-10-14) through the TypeSafe decision protocol. Same price as jev-latest, which points to it.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "jev-1.13",
    provider: "typesafe",
    description:
      "Jev 1.13 through the TypeSafe decision protocol. Superseded by jev-1.14 at the same price. No limit on question count; a request must fit in 64K tokens, 32K per question.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "jev-1.16",
    provider: "openrouter",
    description:
      "Jev 1.16 through OpenRouter. Answers yes/no, choice, and score questions with calibrated probabilities. Introductory price of $0.021 per 1M input tokens through December 31, 2026 (UTC); $0.042 from January 1, 2027.",
    inputTokenCost: 0.021,
    priceChange: { date: "2027-01-01", inputTokenCost: 0.042 },
  },
  {
    type: "decision",
    modelName: "jev-1.14",
    provider: "openrouter",
    description:
      "Jev 1.14 through OpenRouter. Answers yes/no, choice, and score questions with calibrated probabilities.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "jev-1.13",
    provider: "openrouter",
    description:
      "Jev 1.13 through OpenRouter. Answers yes/no, choice, and score questions with calibrated probabilities.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "gpt-6-luna",
    provider: "openai",
    description:
      "GPT-6 Luna through OpenAI's Decisions API. Answers yes/no, choice, and score questions with probabilities. Does not generate text. The cost shown uses the uncached input rate only: it does not reflect OpenAI's cached-input discount, cache-write charges, or the long-context multipliers, so it is an estimate rather than a bound.",
    inputTokenCost: 0.1,
    maxQuestions: 400,
  },
  // Other vendors' decision models on OpenRouter's System One route.
  //
  // Hand-maintained: a snapshot of OpenRouter's list taken 2026-12-22. The
  // list changes often, and nothing refreshes these entries
  // (scripts/refresh-from-modelsdev.ts writes only text models). To redo
  // them, fetch the list (no key needed):
  //
  //   curl -s "https://openrouter.ai/api/v1/models?output_modalities=decisions"
  //
  // modelName is the entry's `id`. inputTokenCost is `pricing.prompt`
  // (dollars per token) times 1,000,000; Jev must come out at 0.042. Every
  // `pricing.completion` was "0". Left out: "~" alias ids, the typesafe/jev-*
  // ids (Jev is listed above by its bare names), and any model whose
  // `endpoints` does not include /api/v1/decisions (cloudflare/clairic is
  // an extraction model). The two Span-01 Lite ids list a prompt price of "0";
  // OpenRouter describes Span-01 Lite as "the free, lighter tier of Span-01".
  // No entry has maxQuestions: neither the list nor OpenRouter's decisions
  // reference states a question cap for these models or for the route.
  {
    type: "decision",
    modelName: "subquadratic/subq-snap-1.3",
    provider: "openrouter",
    description:
      "SubQ Snap 1.3, Subquadratic's long-context decision model over text and images (393K context), through OpenRouter. Image tokens cost $0.04 per 1M, which the cost shown here leaves out.",
    inputTokenCost: 0.02,
  },
  {
    type: "decision",
    modelName: "celeris/celeris-1.1-decision",
    provider: "openrouter",
    description:
      "Celeris 1.1 Decision, Celeris's decision model over text, through OpenRouter.",
    inputTokenCost: 0.004,
  },
  {
    type: "decision",
    modelName: "antdigital/lingdt-decision-fast-1.0:free",
    provider: "openrouter",
    description:
      "LingDT Decision Fast 1.0, Ant Digital's Ling-based decision model for software engineering judgments over code, through OpenRouter's free route.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "baseten/groundhog-1",
    provider: "openrouter",
    description:
      "Groundhog 1, a decision model from Baseten's Base Labs built on Gemma 4 26B A4B (mixture-of-experts, 4B active), through OpenRouter.",
    inputTokenCost: 0.035,
  },
  {
    type: "decision",
    modelName: "baseten/bison-1",
    provider: "openrouter",
    description:
      "Bison 1, a 31B decision model from Baseten's Base Labs built on Gemma 4 31B, through OpenRouter.",
    inputTokenCost: 0.1,
  },
  {
    type: "decision",
    modelName: "microsoft/microsoft-decision-1.1",
    provider: "openrouter",
    description:
      "Microsoft-Decision-1.1, the successor to Microsoft-Decision-1, through OpenRouter.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "levanto/sage2",
    provider: "openrouter",
    description:
      "Sage 2, Levanto's decision model over text, through OpenRouter. Its route also lists $1 per 1M output tokens, which the cost shown here leaves out.",
    inputTokenCost: 0.1,
  },
  {
    type: "decision",
    modelName: "langchain/raven-1:free",
    provider: "openrouter",
    description:
      "raven-1, LangChain's model for scoring and labeling agent trajectories, through OpenRouter's free route.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "perplexity/guardian-1-decider",
    provider: "openrouter",
    description:
      "Guardian 1 Decider, Perplexity's decision model for cybersecurity, through OpenRouter.",
    inputTokenCost: 0.02,
  },
  {
    type: "decision",
    modelName: "nvidia/nemotron-3.5-decision-8b",
    provider: "openrouter",
    description:
      "Nemotron 3.5 Decision 8B, NVIDIA's decision model over text, through OpenRouter.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "nvidia/nemotron-3.5-decision-8b:free",
    provider: "openrouter",
    description:
      "Nemotron 3.5 Decision 8B through OpenRouter's free route.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "liquid/d1.3",
    provider: "openrouter",
    description:
      "d1.3, Liquid AI's fast, cost-efficient omnimodal decision model, through OpenRouter.",
    inputTokenCost: 0.02,
  },
  {
    type: "decision",
    modelName: "nace-ai/drex-max-v2",
    provider: "openrouter",
    description:
      "Drex Max v2, Nace.AI's 27B multimodal decision model, through OpenRouter.",
    inputTokenCost: 0.06,
  },
  {
    type: "decision",
    modelName: "cloudflare/clef-2",
    provider: "openrouter",
    description:
      "Clef 2, Cloudflare's multimodal decision model, through OpenRouter.",
    inputTokenCost: 0.24,
  },
  {
    type: "decision",
    modelName: "morph/prism",
    provider: "openrouter",
    description:
      "Prism, Morph's AI-text detector, through OpenRouter. It answers one fixed yes/no question (was the text written by AI) and an optional choice of which provider wrote it.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "liquid/d1.3-ultra",
    provider: "openrouter",
    description:
      "d1.3-ultra, Liquid AI's most capable omnimodal decision model, through OpenRouter.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "liquid/d1.2",
    provider: "openrouter",
    description:
      "d1.2, Liquid AI's fast, cost-efficient omnimodal decision model, through OpenRouter.",
    inputTokenCost: 0.02,
  },
  {
    type: "decision",
    modelName: "heygen/heygen-decision-1-turbo",
    provider: "openrouter",
    description:
      "HeyGen Decision 1 Turbo, the lower-cost variant of HeyGen Decision 1 (text, images, and video), through OpenRouter.",
    inputTokenCost: 0.09,
  },
  {
    type: "decision",
    modelName: "heygen/heygen-decision-1",
    provider: "openrouter",
    description:
      "HeyGen Decision 1, HeyGen's decision model over text, images, and video, through OpenRouter.",
    inputTokenCost: 0.14,
  },
  {
    type: "decision",
    modelName: "perplexity/pplx-decider-flash-v1.3:free",
    provider: "openrouter",
    description:
      "Decider Flash V1.3, the smaller sibling of Perplexity's Decider V1.3, through OpenRouter's free route.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "perplexity/pplx-decider-v1.3:free",
    provider: "openrouter",
    description:
      "Decider V1.3, Perplexity's successor to Decider V1.2, through OpenRouter's free route.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "google/gemini-decision-2",
    provider: "openrouter",
    description:
      "Gemini Decision 2, Google's successor to Gemini Decision 1 for the Decisions API (text, images, audio, video, and files), through OpenRouter.",
    inputTokenCost: 0.1,
  },
  {
    type: "decision",
    modelName: "google/gemini-decision-1",
    provider: "openrouter",
    description:
      "Gemini Decision 1, Google's model for the Decisions API, through OpenRouter. Succeeded by google/gemini-decision-2.",
    inputTokenCost: 0.1,
  },
  {
    type: "decision",
    modelName: "parallel/decisions-fast",
    provider: "openrouter",
    description:
      "Parallel's web-grounded decision model, through OpenRouter. Listed at a prompt price of 0.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "morph/reflex",
    provider: "openrouter",
    description:
      "Morph's decision model Reflex, through OpenRouter.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "baseten/joey-1",
    provider: "openrouter",
    description:
      "Joey 1, a 2B decision model from Baseten's Base Labs built on Qwen3.5-2B, through OpenRouter.",
    inputTokenCost: 0.01,
  },
  {
    type: "decision",
    modelName: "baseten/mammoth-1",
    provider: "openrouter",
    description:
      "Mammoth 1, a 27B decision model from Baseten's Base Labs built on Qwen3.5-27B, through OpenRouter.",
    inputTokenCost: 0.1,
  },
  {
    type: "decision",
    modelName: "baseten/elephant-1",
    provider: "openrouter",
    description:
      "Elephant 1, a 9B decision model from Baseten's Base Labs built on Qwen3.5-9B, through OpenRouter.",
    inputTokenCost: 0.035,
  },
  {
    type: "decision",
    modelName: "perplexity/pplx-decider-flash-v1.2",
    provider: "openrouter",
    description:
      "Decider Flash V1.2, Perplexity's 4B decision model and the cheaper sibling of Decider V1.2, through OpenRouter. Expires December 28, 2026.",
    inputTokenCost: 0.01,
  },
  {
    type: "decision",
    modelName: "perplexity/pplx-decider-v1.2",
    provider: "openrouter",
    description:
      "Decider V1.2, Perplexity's 27B decision model, through OpenRouter.",
    inputTokenCost: 0.02,
  },
  {
    type: "decision",
    modelName: "respan/span-02",
    provider: "openrouter",
    description:
      "Span-02, an open-weight decision model from Respan, through OpenRouter.",
    inputTokenCost: 0.01,
  },
  {
    type: "decision",
    modelName: "liquid/d1-ultra",
    provider: "openrouter",
    description:
      "d1-ultra, Liquid AI's largest decision model, through OpenRouter.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "scaledown/classify-1",
    provider: "openrouter",
    description:
      "Classify-1, ScaleDown's structured decision model, through OpenRouter.",
    inputTokenCost: 0.04,
  },
  {
    type: "decision",
    modelName: "microsoft/microsoft-decision-1",
    provider: "openrouter",
    description:
      "Microsoft-Decision-1, Microsoft's small model for fast decisions, through OpenRouter.",
    inputTokenCost: 0.042,
  },
  {
    type: "decision",
    modelName: "cloudflare/clef-omni",
    provider: "openrouter",
    description:
      "Clef Omni, the mixture-of-experts member of Cloudflare's open-source Clef family (Qwen3-Omni-30B-A3B), through OpenRouter.",
    inputTokenCost: 0.15,
  },
  {
    type: "decision",
    modelName: "upstage/solar-decide-flash",
    provider: "openrouter",
    description:
      "Solar Decide Flash, Upstage's low-latency decision model on Solar Mini 4, through OpenRouter.",
    inputTokenCost: 0.05,
  },
  {
    type: "decision",
    modelName: "openai/gpt-6-luna-decisions",
    provider: "openrouter",
    description:
      "GPT-6 Luna served through OpenAI's Decisions API, reached through OpenRouter's System One route.",
    inputTokenCost: 0.1,
  },
  {
    type: "decision",
    modelName: "cloudflare/clef-flash",
    provider: "openrouter",
    description:
      "Clef Flash, the fast 9B member of Cloudflare's open-source Clef family (Qwen3.5-9B), through OpenRouter.",
    inputTokenCost: 0.038,
  },
  {
    type: "decision",
    modelName: "cloudflare/clef",
    provider: "openrouter",
    description:
      "Clef, Cloudflare's open-source 27B multimodal decision model (Qwen3.8-27B), through OpenRouter. OpenRouter lists $0.24 per 1M input tokens; its DeepInfra endpoint charges $0.192.",
    inputTokenCost: 0.24,
  },
  {
    type: "decision",
    modelName: "upstage/solar-decide",
    provider: "openrouter",
    description:
      "Solar Decide, Upstage's structured decision model on Solar Mini 4, through OpenRouter.",
    inputTokenCost: 0.05,
  },
  {
    type: "decision",
    modelName: "respan/span-01",
    provider: "openrouter",
    description:
      "Span-01, Respan's behavior scoring model, through OpenRouter.",
    inputTokenCost: 0.02,
  },
  {
    type: "decision",
    modelName: "respan/span-01-lite",
    provider: "openrouter",
    description:
      "Span-01 Lite, the free lighter tier of Respan's Span-01 behavior scoring model, through OpenRouter.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "respan/span-01-lite:free",
    provider: "openrouter",
    description:
      "Span-01 Lite, the free lighter tier of Respan's Span-01 behavior scoring model, through OpenRouter's free route.",
    inputTokenCost: 0,
  },
  {
    type: "decision",
    modelName: "jaredpalmer/kev-4b",
    provider: "openrouter",
    description:
      "Kev 4B, Jared Palmer's small open-weight decision model on Qwen3.5-4B-Base, through OpenRouter.",
    inputTokenCost: 0.042,
  },
];

export type TextModelName = (typeof textModels)[number]["modelName"];
export type ImageModelName = (typeof imageModels)[number]["modelName"];
export type SpeechToTextModelName =
  (typeof speechToTextModels)[number]["modelName"];
export type TextToSpeechModelName =
  (typeof textToSpeechModels)[number]["modelName"];
export type EmbeddingsModelName =
  (typeof embeddingsModels)[number]["modelName"];
export type ModelName = string; // TextModelName | ImageModelName | SpeechToTextModelName;

export const hostedTools: HostedTool[] = [
  {
    name: "web_search",
    provider: "anthropic",
    category: "web_search",
    description: "Server-side web search with citations.",
    providerToolId: "web_search",
    pricing: { unit: "per_call", amount: 0.01, note: "$10 per 1,000 searches, plus content tokens." },
  },
  {
    name: "web_fetch",
    provider: "anthropic",
    category: "url_context",
    description: "Fetch and read a specific URL.",
    providerToolId: "web_fetch",
    pricing: { unit: "free", note: "No extra charge beyond tokens." },
  },
  {
    name: "code_execution",
    provider: "anthropic",
    category: "code_execution",
    description: "Run code in a sandboxed container.",
    providerToolId: "code_execution",
    pricing: { unit: "per_hour", amount: 0.05, freeAllowance: "1,550 container-hours/month", note: "Free when web_search_20260209 or web_fetch_20260209 (or later versions) is in the same request. 5-minute minimum execution time per container." },
  },
  {
    name: "web_search",
    provider: "openai-responses",
    category: "web_search",
    description: "Server-side web search (Responses API).",
    providerToolId: "web_search",
    pricing: { unit: "per_call", amount: 0.01, note: "$10/1k standard; $25/1k preview non-reasoning (search tokens free); otherwise search tokens billed at model rates." },
  },
  {
    // The same tool on a ChatGPT plan. The plan pays, so no cost is
    // estimated ("free" is never priced). OpenAI: "Web search remains
    // subject to model and account/workspace policy", so a request can
    // still be refused.
    name: "web_search",
    provider: "openai-subscription",
    category: "web_search",
    description: "Server-side web search (Responses API), paid from the user's ChatGPT plan.",
    providerToolId: "web_search",
    pricing: { unit: "free", note: "Paid from the user's ChatGPT plan; no price per search." },
  },
  {
    name: "file_search",
    provider: "openai-responses",
    category: "file_search",
    description: "Semantic + keyword search over uploaded files.",
    providerToolId: "file_search",
    pricing: { unit: "per_call", amount: 0.0025, note: "$2.50 per 1,000 calls, plus $0.10/GB-day vector storage (first 1 GB free)." },
  },
  {
    name: "code_interpreter",
    provider: "openai-responses",
    category: "code_execution",
    description: "Run Python in a sandboxed container.",
    providerToolId: "code_interpreter",
    pricing: { unit: "per_session", amount: 0.03, note: "$0.03 per 20-minute session (1 GB container); $0.12 for 4 GB, $0.48 for 16 GB, $1.92 for 64 GB. Billed by the minute, with a 5-minute minimum per session." },
  },
  {
    name: "image_generation",
    provider: "openai-responses",
    category: "image_generation",
    description: "Generate images with a GPT Image model as a tool.",
    providerToolId: "image_generation",
    pricing: { unit: "tokens", note: "Billed at the image model's token rates: gpt-image-2.5-sunburst/flare and gpt-image-2 $5/$8/$30 per 1M text-in/image-in/image-out (cached $1.25 text / $2 image, Responses API only). The gpt-image-2.6 models are Image API only and cannot be used through this tool." },
  },
  {
    name: "google_search",
    provider: "google",
    category: "web_search",
    description: "Grounding with Google Search.",
    providerToolId: "google_search",
    pricing: {
      unit: "per_call",
      amount: 0.014,
      freeAllowance: "5,000 search requests/month (shared across Gemini 3 and newer models)",
      note: "Billed per query; a request may issue multiple queries. Gemini 3 and newer are subject to a default daily cap of 1,500 requests.",
      perModel: {
        // gemini-2.5-pro and gemini-2.5-flash route to Gemini 3 models, so
        // they pay the per-query rate above.
        "gemini-2.5-flash-lite": { amount: 0.035, freeAllowance: "1,500/day shared", note: "Billed per prompt (Gemini 2.5)." },
      },
    },
  },
  {
    name: "code_execution",
    provider: "google",
    category: "code_execution",
    description: "Run Python generated by the model.",
    providerToolId: "code_execution",
    pricing: { unit: "tokens", note: "Billed as tokens; no separate tool fee." },
  },
  {
    name: "url_context",
    provider: "google",
    category: "url_context",
    description: "Ground responses on specific URLs you provide.",
    providerToolId: "url_context",
    pricing: { unit: "tokens", note: "Tokens only." },
  },
  {
    name: "maps_grounding",
    provider: "google",
    category: "maps_grounding",
    description: "Grounding with Google Maps (Gemini 4, Gemini 3 and Gemini 2.5 Flash-Lite).",
    providerToolId: "google_maps",
    models: ["gemini-4-carbon", "gemini-4-argon", "gemini-4-neon", "gemini-helium", "gemini-4-hydrogen", "gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-3.6-flash", "gemini-3.8-flash", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite"],
    pricing: {
      unit: "per_call",
      amount: 0.014,
      freeAllowance: "5,000 grounded prompts/month (Gemini 3 and newer)",
      note: "$14 per 1,000 search queries on Gemini 3 and newer models.",
      perModel: {
        "gemini-2.5-flash-lite": { amount: 0.025, freeAllowance: "1,500/day", note: "$25 per 1,000 grounded prompts (Gemini 2.5)." },
      },
    },
  },
  {
    name: "web_search",
    provider: "openrouter",
    category: "web_search",
    description:
      "Web search via OpenRouter. A request with function tools gets the openrouter:web_search server tool, and the model decides when to search; a request without them gets the web plugin, which searches once per request and works with models that cannot call tools. Native search where the model supports it, otherwise Exa. Adds citations as annotations.",
    providerToolId: "openrouter:web_search",
    pricing: {
      unit: "per_call",
      amount: 0.007,
      note: "Exa auto: $0.007 per request, including up to 10 results; $0.001 per additional result. Exa Deep Lite and Deep $0.012, Deep Reasoning $0.015. Plus token cost for inserted context. Native search is billed at the model provider's own rate.",
    },
  },
];

export const registeredTextModels: TextModel[] = [];

export function registerTextModel(
  model: Omit<TextModel, "type"> & { type?: "text" },
) {
  registeredTextModels.push({ ...model, type: "text" });
}

let registeredModelData: ModelDataBlob | null = null;

export function registerModelData(blob: ModelDataBlob): void {
  registeredModelData = blob;
}

export function clearModelData(): void {
  registeredModelData = null;
}

export function getRegisteredModelData(): ModelDataBlob | null {
  return registeredModelData;
}

function baselineModels(): ModelType[] {
  return [
    ...textModels,
    ...imageModels,
    ...speechToTextModels,
    ...textToSpeechModels,
    ...registeredTextModels,
    ...embeddingsModels,
    ...decisionModels,
  ] as ModelType[];
}

/**
 * All known models: the baked-in catalog merged with any registered
 * (refreshed) model data and optional per-request overrides. This is the same
 * data `getModel` searches, exposed as a list so callers can enumerate, filter,
 * or display the catalog (e.g. a model picker). Fields worth filtering on live
 * on `ModelType`: `provider`, `openWeights`, `inputTokenCost` / `outputTokenCost`,
 * `maxInputTokens`, and `modalities`.
 */
export function getAllModels(requestData?: ModelDataBlob): ModelType[] {
  let models = baselineModels();
  if (registeredModelData) {
    models = mergeModelData(models, registeredModelData.models);
  }
  if (requestData) {
    models = mergeModelData(models, requestData.models);
  }
  return models;
}

export function getModel(
  modelName: ModelName,
  requestData?: ModelDataBlob,
): ModelType | undefined {
  return getAllModels(requestData).find(
    (model) => model.modelName === modelName,
  );
}

/**
 * Like `getModel`, but also matches on `provider`. Use this whenever a
 * modelName may collide across providers (the merge key everywhere else in
 * this module is `type:provider:modelName`) — plain `getModel` returns whichever
 * matching entry comes first and can silently pick the wrong provider.
 */
export function getModelForProvider(
  provider: string,
  modelName: ModelName,
  requestData?: ModelDataBlob,
): ModelType | undefined {
  return getAllModels(requestData).find(
    (model) => model.modelName === modelName && model.provider === provider,
  );
}

/** The decision-model entry for this provider and name, if there is one.
 *  A text model may share the name, so this looks only at decision
 *  entries. */
export function getDecisionModelForProvider(
  provider: string,
  modelName: ModelName,
  requestData?: ModelDataBlob,
): DecisionModel | undefined {
  return getAllModels(requestData)
    .filter(isDecisionModel)
    .find((model) => model.modelName === modelName && model.provider === provider);
}

/**
 * API-variant provider names mapped to the catalog providers whose entries
 * they share, in the order to look. "openai-responses" is the same vendor
 * with the same pricing and modalities as "openai" — only Responses-exclusive
 * models are cataloged under "openai-responses" itself. Unrelated providers (gateways like
 * "openrouter"/"openai-compat", custom registrations) are deliberately NOT
 * aliased: a same-named model under another provider must not lend its
 * pricing or capabilities across providers.
 *
 * "openai-subscription" is the same models on a ChatGPT plan, reached through
 * the Responses API, so it shares the entries of both. It takes their
 * capabilities (reasoning, modalities); its client reports no cost, so their
 * prices are never used for it.
 */
const PROVIDER_FAMILY_ALIAS: Record<string, string[]> = {
  "openai-responses": ["openai"],
  "openai-subscription": ["openai-responses", "openai"],
};

/**
 * Like `getModelForProvider`, but when the exact provider key misses and the
 * provider is a known API variant (e.g. "openai-responses"), retries under
 * the providers it shares entries with ("openai"). The exact match always
 * wins so variant-exclusive entries (o3-pro etc.) keep their own data.
 */
export function resolveModelForProvider(
  provider: string,
  modelName: ModelName,
  requestData?: ModelDataBlob,
): ModelType | undefined {
  for (const name of [provider, ...(PROVIDER_FAMILY_ALIAS[provider] ?? [])]) {
    const entry = getModelForProvider(name, modelName, requestData);
    if (entry) {
      return entry;
    }
  }
  return undefined;
}

/**
 * False when the provider's registry entry for the model says
 * `temperatureSupported: false`. Models the registry doesn't know, and
 * entries that don't say, accept a temperature.
 */
export function modelAcceptsTemperature(
  provider: string,
  modelName: ModelName,
  requestData?: ModelDataBlob,
): boolean {
  const model = resolveModelForProvider(provider, modelName, requestData);
  if (model && isTextModel(model) && model.temperatureSupported === false) {
    return false;
  }
  return true;
}

/**
 * Whether a model is known to accept the given input modality ("image", "pdf", …).
 * Returns undefined when the model is unknown or carries no `modalities` data —
 * callers should treat undefined as "don't gate".
 */
export function modelSupportsInputModality(
  modelName: ModelName,
  modality: string,
  requestData?: ModelDataBlob,
  provider?: string,
): boolean | undefined {
  let model: ModelType | undefined;
  if (provider !== undefined) {
    model = resolveModelForProvider(provider, modelName, requestData);
  } else {
    model = getModel(modelName, requestData);
  }
  if (!model || model.type !== "text") {
    return undefined;
  }
  const inputs = model.modalities?.input;
  if (!inputs) {
    return undefined;
  }
  return inputs.includes(modality);
}

export function getHostedTools(opts: {
  provider?: string;
  model?: string;
  category?: string;
  includeDisabled?: boolean;
  modelData?: ModelDataBlob;
} = {}): HostedTool[] {
  // Start from a copy so callers can never mutate the baseline registry.
  let tools = [...hostedTools];
  if (registeredModelData) {
    tools = mergeHostedTools(tools, registeredModelData.hostedTools);
  }
  if (opts.modelData) {
    tools = mergeHostedTools(tools, opts.modelData.hostedTools);
  }

  // A provider override is authoritative: it decides which API the model routes
  // through, and therefore which hosted tools are available for it.
  let modelProvider: string | undefined;
  if (opts.model) {
    if (opts.provider) {
      modelProvider = opts.provider;
    } else {
      modelProvider = getModel(opts.model, opts.modelData)?.provider;
    }
  }

  return tools.filter((tool) => {
    if (tool.disabled && !opts.includeDisabled) {
      return false;
    }
    if (opts.provider && tool.provider !== opts.provider) {
      return false;
    }
    if (opts.category && tool.category !== opts.category) {
      return false;
    }
    if (opts.model) {
      if (tool.provider !== modelProvider) {
        return false;
      }
      if (tool.models && !tool.models.includes(opts.model)) {
        return false;
      }
    }
    return true;
  });
}

export function hostedToolPricingFor(
  tool: HostedTool,
  model?: string,
): HostedToolPrice | undefined {
  if (!tool.pricing) {
    return undefined;
  }
  // Drop perModel from the base; merge the override for `model` when present.
  // The return type is HostedToolPrice, so the result can never carry perModel.
  const { perModel, ...base } = tool.pricing;
  if (model && perModel && perModel[model]) {
    return { ...base, ...perModel[model] };
  }
  return base;
}

export function isImageModel(model: ModelType): model is ImageModel {
  return model.type === "image";
}

export function isTextModel(model: ModelType): model is TextModel {
  return model.type === "text";
}

export function isSpeechToTextModel(
  model: ModelType,
): model is SpeechToTextModel {
  return model.type === "speech-to-text";
}
export function isTextToSpeechModel(
  model: ModelType,
): model is TextToSpeechModel {
  return model.type === "text-to-speech";
}

/** Audio-input constraints, readable off either a dedicated STT model or a
 *  multimodal text model. Empty for any other model type. */
export function audioInputConstraints(
  model: ModelType,
): { maxBytes?: number; supportedMimeTypes?: readonly string[] } {
  if (model.type === "speech-to-text" || model.type === "text") {
    return { maxBytes: model.maxBytes, supportedMimeTypes: model.supportedMimeTypes };
  }
  return {};
}
export function isEmbeddingsModel(model: ModelType): model is EmbeddingsModel {
  return model.type === "embeddings";
}

export function isDecisionModel(model: ModelType): model is DecisionModel {
  return model.type === "decision";
}

export const ModelNameSchema = z
  .string()
  .regex(
    /^[a-zA-Z0-9._:@/-]+$/,
    "Model name must only contain letters, numbers, dots, underscores, hyphens, colons, slashes, and @",
  );

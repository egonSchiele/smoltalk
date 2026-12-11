import { describe, it, expect, vi, beforeEach } from "vitest";
import { transcribe } from "../transcription.js";

const generateContent = vi.fn();
vi.mock("@google/genai", () => {
  class GoogleGenAI {
    models = { generateContent };
    constructor(_: unknown) {}
  }
  return { GoogleGenAI };
});

describe("GoogleTranscriptionClient", () => {
  beforeEach(() => {
    generateContent.mockReset();
  });

  it("sends inline audio + instruction and maps text + usage", async () => {
    generateContent.mockResolvedValue({
      text: "the transcript",
      usageMetadata: {
        promptTokenCount: 1100,
        promptTokensDetails: [{ modality: "AUDIO", tokenCount: 1000 }],
        candidatesTokenCount: 20,
        totalTokenCount: 1120,
      },
    });

    const res = await transcribe(
      { kind: "bytes", data: new Uint8Array([1, 2, 3]), mimeType: "audio/wav" },
      { model: "gemini-2.5-flash", apiKey: { google: "gk" }, language: "en" },
    );

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.value.text).toBe("the transcript");
      expect(res.value.usage).toMatchObject({ inputTokens: 100, inputAudioTokens: 1000, outputTokens: 20 });
    }

    const req = generateContent.mock.calls[0][0];
    expect(req.model).toBe("gemini-2.5-flash");
    const parts = req.contents[0].parts;
    expect(parts[0].inlineData.mimeType).toBe("audio/wav");
    expect(typeof parts[0].inlineData.data).toBe("string"); // base64
    expect(parts[1].text).toMatch(/transcribe/i);
    expect(parts[1].text).toMatch(/en/); // language folded in
  });

  it("fails with a clear message when no API key is present", async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await transcribe(
      { kind: "bytes", data: new Uint8Array([1]), mimeType: "audio/wav" },
      { model: "gemini-2.5-flash", provider: "google", apiKey: {} },
    );
    expect(res.success).toBe(false);
  });

  it("maps canonical MP3 MIME to Google's documented wire MIME", async () => {
    generateContent.mockResolvedValue({ text: "ok" });
    await transcribe(
      { kind: "bytes", data: new Uint8Array([1]), mimeType: "audio/mpeg" },
      { model: "gemini-2.5-flash", apiKey: { google: "gk" } },
    );
    expect(generateContent.mock.calls[0][0].contents[0].parts[0].inlineData.mimeType).toBe("audio/mp3");
  });

  it("rejects timestamps without dispatching", async () => {
    const res = await transcribe(
      { kind: "bytes", data: new Uint8Array([1]), mimeType: "audio/wav" },
      { model: "gemini-2.5-flash", apiKey: { google: "gk" }, timestampGranularity: "word" },
    );
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/timestamp/i);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("rejects a total encoded request over the inline limit", async () => {
    const res = await transcribe(
      { kind: "bytes", data: new Uint8Array(14_000_000), mimeType: "audio/wav" },
      {
        model: "gemini-2.5-flash",
        apiKey: { google: "gk" },
        prompt: "x".repeat(1_500_000),
      },
    );
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/20 MB inline request limit/i);
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe.each(["gemini-transcribe-1", "gemini-3.5-transcribe"])(
  "GoogleTranscriptionClient with %s",
  (model) => {
    const audio = { kind: "bytes", data: new Uint8Array([1, 2, 3]), mimeType: "audio/wav" } as const;
    const opts = { model, apiKey: { google: "gk" } };

    beforeEach(() => {
      generateContent.mockReset();
      generateContent.mockResolvedValue({
        candidates: [{ content: { parts: [{ text: "hi there" }] } }],
      });
    });

    it("sends only the audio, with no instruction text", async () => {
      const res = await transcribe(audio, opts);

      expect(res.success).toBe(true);
      const req = generateContent.mock.calls[0][0];
      expect(req.contents[0].parts).toHaveLength(1);
      expect(req.contents[0].parts[0].inlineData.mimeType).toBe("audio/wav");
      expect(req.config.audioTranscriptionConfig).toBeUndefined();
    });

    // The SDK's `text` getter logs a warning when a reply also carries
    // audioTranscription parts, as these models' replies always do.
    it("reads the transcript from the parts, not the SDK's text getter", async () => {
      const textGetter = vi.fn(() => "from getter");
      generateContent.mockResolvedValue({
        get text() {
          return textGetter();
        },
        candidates: [{ content: { parts: [{ text: "hi " }, { text: "there" }] } }],
      });

      const res = await transcribe(audio, opts);

      expect(textGetter).not.toHaveBeenCalled();
      expect(res.success).toBe(true);
      if (res.success) expect(res.value.text).toBe("hi there");
    });

    it("passes language as a transcription setting", async () => {
      await transcribe(audio, { ...opts, language: "es" });

      const req = generateContent.mock.calls[0][0];
      expect(req.config.audioTranscriptionConfig).toEqual({ languageCodes: ["es"] });
    });

    it("returns word timestamps in seconds", async () => {
      generateContent.mockResolvedValue({
        text: "hi there",
        candidates: [{ content: { parts: [{
          text: "hi there",
          audioTranscription: {
            text: "hi there",
            languageCode: "en",
            words: [
              { word: "hi", startOffset: "0.040s", endOffset: "0.160s" },
              { word: "there", startOffset: "0.160s", endOffset: "1s" },
            ],
          },
        }] } }],
      });

      const res = await transcribe(audio, { ...opts, timestampGranularity: "word" });

      const req = generateContent.mock.calls[0][0];
      expect(req.config.audioTranscriptionConfig).toEqual({ wordTimestamp: true });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.value.language).toBe("en");
        expect(res.value.words).toEqual([
          { start: 0.04, end: 0.16, word: "hi" },
          { start: 0.16, end: 1, word: "there" },
        ]);
      }
    });

    it("rejects segment timestamps without dispatching", async () => {
      const res = await transcribe(audio, { ...opts, timestampGranularity: "segment" });

      expect(res.success).toBe(false);
      if (!res.success) expect(res.error).toMatch(/segment/);
      expect(generateContent).not.toHaveBeenCalled();
    });

    it("rejects a prompt, which these models ignore", async () => {
      const res = await transcribe(audio, { ...opts, prompt: "Use British spelling." });

      expect(res.success).toBe(false);
      if (!res.success) expect(res.error).toMatch(/prompt/);
      expect(generateContent).not.toHaveBeenCalled();
    });
  },
);

describe("Gemini transcription model pricing", () => {
  it.each([
    // 1,000,000 audio tokens in and 1,000,000 text tokens out.
    ["gemini-transcribe-1", 1.25, 7.5],
    ["gemini-3.5-transcribe", 2, 12],
  ])("prices %s by token", async (model, inputCost, outputCost) => {
    generateContent.mockResolvedValue({
      text: "ok",
      usageMetadata: {
        promptTokenCount: 1_000_000,
        promptTokensDetails: [{ modality: "AUDIO", tokenCount: 1_000_000 }],
        candidatesTokenCount: 1_000_000,
        totalTokenCount: 2_000_000,
      },
    });

    const res = await transcribe(
      { kind: "bytes", data: new Uint8Array([1]), mimeType: "audio/wav" },
      { model, apiKey: { google: "gk" } },
    );

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.value.cost?.inputCost).toBeCloseTo(inputCost, 6);
      expect(res.value.cost?.outputCost).toBeCloseTo(outputCost, 6);
    }
  });
});

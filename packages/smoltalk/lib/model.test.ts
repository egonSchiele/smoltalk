import { describe, it, expect, vi, afterEach } from "vitest";
import type { ModelDataBlob } from "./modelData.js";
import { Model } from "../lib/model.js";
import { promptResult } from "../lib/types.js";

describe("Model", () => {
  describe("with a direct model name", () => {
    it("stores a known model name", () => {
      const model = new Model("gpt-4o");
      expect(model.getModel()).toBe("gpt-4o");
    });

    it("accepts an unknown model name that matches the schema regex", () => {
      const model = new Model("nonexistent-model" as any);
      expect(model.getModel()).toBe("nonexistent-model");
      expect(model.getProvider()).toBeUndefined();
    });

    it("throws on a model name that doesn't match the schema regex", () => {
      expect(() => new Model("bad name with spaces" as any)).toThrow(
        /not recognized/,
      );
    });

    it("throws on an empty model name", () => {
      expect(() => new Model("" as any)).toThrow(/not recognized/);
    });
  });

  describe("calculateCost", () => {
    it("calculates cost for a known text model", () => {
      const model = new Model("gpt-4o");
      const cost = model.calculateCost({
        inputTokens: 1_000_000,
        outputTokens: 500_000,
      });
      expect(cost).not.toBeNull();
      expect(cost!.currency).toBe("USD");
      expect(cost!.inputCost).toBeGreaterThan(0);
      expect(cost!.outputCost).toBeGreaterThan(0);
      expect(cost!.totalCost).toBe(cost!.inputCost + cost!.outputCost);
    });

    it("computes disjoint-bucket cost for OpenAI with cached tokens", () => {
      // gpt-4o: inputTokenCost=2.50, cachedInputTokenCost=1.25, outputTokenCost=10
      // After client normalization, inputTokens is the uncached portion only.
      const model = new Model("gpt-4o");
      const cost = model.calculateCost({
        inputTokens: 800_000,
        outputTokens: 0,
        cachedInputTokens: 200_000,
      });
      expect(cost).not.toBeNull();
      // 800_000 @ $2.50/M = $2.00
      // 200_000 @ $1.25/M = $0.25
      expect(cost!.inputCost).toBeCloseTo(2.0, 6);
      expect(cost!.cachedInputCost).toBeCloseTo(0.25, 6);
      expect(cost!.totalCost).toBeCloseTo(2.25, 6);
    });

    it("computes disjoint-bucket cost for Gemini with cached tokens", () => {
      // gemini-2.5-flash: inputTokenCost=0.30, cachedInputTokenCost=0.03, outputTokenCost=2.50
      // After client normalization, inputTokens is the uncached portion only.
      const model = new Model("gemini-2.5-flash");
      const cost = model.calculateCost({
        inputTokens: 700_000,
        outputTokens: 0,
        cachedInputTokens: 300_000,
      });
      expect(cost).not.toBeNull();
      // 700_000 @ $0.30/M = $0.21
      // 300_000 @ $0.03/M = $0.009
      expect(cost!.inputCost).toBeCloseTo(0.21, 6);
      expect(cost!.cachedInputCost).toBeCloseTo(0.009, 6);
      expect(cost!.totalCost).toBeCloseTo(0.219, 6);
    });

    it("computes disjoint-bucket cost for Anthropic with cache reads + cache creation", () => {
      const model = new Model("claude-opus-4-7");
      // inputTokenCost=5, cachedInputTokenCost=0.5, cacheCreationInputTokenCost=6.25, outputTokenCost=25
      // All three buckets are disjoint; no subtraction needed.
      const cost = model.calculateCost({
        inputTokens: 500_000,
        outputTokens: 0,
        cachedInputTokens: 300_000,
        cacheCreationInputTokens: 200_000,
      });
      expect(cost).not.toBeNull();
      // 500_000 @ $5/M     = $2.50
      // 300_000 @ $0.50/M  = $0.15
      // 200_000 @ $6.25/M  = $1.25
      expect(cost!.inputCost).toBeCloseTo(2.5, 6);
      expect(cost!.cachedInputCost).toBeCloseTo(0.15, 6);
      expect(cost!.cacheCreationInputCost).toBeCloseTo(1.25, 6);
      expect(cost!.totalCost).toBeCloseTo(3.9, 6);
    });

    describe("long-context pricing", () => {
      // gemini-3.1-pro-preview: base input=2, cached=0.2, output=12;
      // above 200k prompt tokens: input=4, cached=0.4, output=18.
      it("uses base rates at or below the threshold", () => {
        const model = new Model("gemini-3.1-pro-preview");
        const cost = model.calculateCost({
          inputTokens: 200_000,
          outputTokens: 100_000,
        });
        // 200_000 @ $2/M = $0.40; 100_000 @ $12/M = $1.20
        expect(cost!.inputCost).toBeCloseTo(0.4, 6);
        expect(cost!.outputCost).toBeCloseTo(1.2, 6);
      });

      it("uses long-context rates for the whole request above the threshold", () => {
        const model = new Model("gemini-3.1-pro-preview");
        const cost = model.calculateCost({
          inputTokens: 300_000,
          outputTokens: 100_000,
        });
        // 300_000 @ $4/M = $1.20; 100_000 @ $18/M = $1.80
        expect(cost!.inputCost).toBeCloseTo(1.2, 6);
        expect(cost!.outputCost).toBeCloseTo(1.8, 6);
        expect(cost!.totalCost).toBeCloseTo(3.0, 6);
      });

      it("counts cached tokens toward the threshold and prices them at the long rate", () => {
        const model = new Model("gemini-3.1-pro-preview");
        // 150k uncached + 100k cached = 250k prompt tokens, over 200k.
        const cost = model.calculateCost({
          inputTokens: 150_000,
          outputTokens: 0,
          cachedInputTokens: 100_000,
        });
        // 150_000 @ $4/M = $0.60; 100_000 @ $0.40/M = $0.04
        expect(cost!.inputCost).toBeCloseTo(0.6, 6);
        expect(cost!.cachedInputCost).toBeCloseTo(0.04, 6);
      });

      it("prices cache writes at the long-context cache-write rate above the threshold", () => {
        // claude-haiku-5-5: base cache write=0.125; above 100k prompt tokens
        // input=0.5 and cache write=0.625.
        const model = new Model("claude-haiku-5-5");
        // 90k uncached + 20k cache writes = 110k prompt tokens, over 100k.
        const cost = model.calculateCost({
          inputTokens: 90_000,
          outputTokens: 0,
          cacheCreationInputTokens: 20_000,
        });
        // 90_000 @ $0.50/M = $0.045; 20_000 @ $0.625/M = $0.0125
        expect(cost!.inputCost).toBeCloseTo(0.045, 6);
        expect(cost!.cacheCreationInputCost).toBeCloseTo(0.0125, 6);
      });

      it("keeps the base rate for a field the long-context tier leaves out", () => {
        // gpt-5.4-pro: base input=30, output=180; its long tier sets only
        // input=60 and output=270, and the model has no cached rate at all.
        const model = new Model("gpt-5.4-pro");
        const cost = model.calculateCost({
          inputTokens: 300_000,
          outputTokens: 0,
          cachedInputTokens: 100_000,
        });
        // Cached tokens fold into input at the long input rate:
        // 400_000 @ $60/M = $24
        expect(cost!.inputCost).toBeCloseTo(24, 6);
        expect(cost!.cachedInputCost).toBeUndefined();
      });
    });

    it("falls back to full input price when cache prices are missing", () => {
      // Legacy/disabled model without cachedInputTokenCost in the registry.
      // The provider still billed for those tokens, so we charge at the
      // full input rate to keep totalCost honest.
      const model = new Model("claude-3-5-haiku-latest");
      const cost = model.calculateCost({
        inputTokens: 800_000,
        outputTokens: 0,
        cachedInputTokens: 200_000,
      });
      expect(cost).not.toBeNull();
      // 800_000 + 200_000 @ $0.80/M = $0.80
      expect(cost!.totalCost).toBeCloseTo(0.8, 6);
    });

    it("falls back to the name-keyed catalog entry for an API-variant provider", () => {
      // gpt-5-mini is cataloged under provider "openai"; a client built with
      // the API-variant provider "openai-responses" must still find pricing.
      const variant = new Model("gpt-5-mini", "openai-responses");
      const family = new Model("gpt-5-mini", "openai");
      const usage = { inputTokens: 1000, outputTokens: 1000 };
      const variantCost = variant.calculateCost(usage);
      expect(variantCost).not.toBeNull();
      expect(variantCost).toEqual(family.calculateCost(usage));
    });

    it("still resolves a provider-keyed entry when one exists", () => {
      // o3-pro is cataloged under "openai-responses" itself; the exact
      // provider match must keep winning over any name-only fallback.
      const model = new Model("o3-pro", "openai-responses");
      const cost = model.calculateCost({
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      });
      expect(cost).not.toBeNull();
      // inputTokenCost=20, outputTokenCost=80
      expect(cost!.inputCost).toBeCloseTo(20, 6);
      expect(cost!.outputCost).toBeCloseTo(80, 6);
    });

    it("does not borrow pricing across unrelated providers", () => {
      // Gateways may price the same model name differently; only known
      // API-variant aliases fall back, everything else stays null.
      const model = new Model("gemini-2.5-flash", "openrouter");
      const cost = model.calculateCost({ inputTokens: 1000, outputTokens: 1000 });
      expect(cost).toBeNull();
    });

    it("returns null for non-text models", () => {
      // Image models don't have text pricing
      const model = new Model("gpt-image-1" as any);
      const cost = model.calculateCost({
        inputTokens: 1000,
        outputTokens: 500,
      });
      expect(cost).toBeNull();
    });

    describe("priceChange", () => {
      // Keep the historical promotion independent of the live catalog.
      const modelData: ModelDataBlob = {
        schemaVersion: 1,
        generatedAt: "2026-12-01T00:00:00Z",
        hostedTools: [],
        models: [
          {
            type: "text",
            provider: "google",
            modelName: "gemini-3.8-flash",
            maxInputTokens: 1048576,
            maxOutputTokens: 65536,
            inputTokenCost: 0.75,
            outputTokenCost: 3.75,
            cachedInputTokenCost: 0.075,
            priceChange: {
              date: "2027-01-01",
              inputTokenCost: 1.5,
              outputTokenCost: 7.5,
              cachedInputTokenCost: 0.15,
            },
          },
          {
            type: "text-to-speech",
            provider: "google",
            modelName: "gemini-3.8-flash-tts",
            inputTokenCost: 0.5,
            outputAudioTokenCost: 9,
            priceChange: { date: "2027-01-01", inputTokenCost: 1, outputAudioTokenCost: 18 },
          },
        ],
      };

      afterEach(() => {
        vi.useRealTimers();
      });

      // gemini-3.8-flash: $0.75 input / $3.75 output until 2027-01-01, then $1.50 / $7.50.
      it("uses the base rates before the change date", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
        const cost = new Model("gemini-3.8-flash", "google", modelData).calculateCost({
          inputTokens: 1_000_000,
          outputTokens: 1_000_000,
        });
        expect(cost!.inputCost).toBeCloseTo(0.75, 6);
        expect(cost!.outputCost).toBeCloseTo(3.75, 6);
      });

      it("uses the changed rates from the change date on", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
        const cost = new Model("gemini-3.8-flash", "google", modelData).calculateCost({
          inputTokens: 1_000_000,
          outputTokens: 1_000_000,
          cachedInputTokens: 1_000_000,
        });
        expect(cost!.inputCost).toBeCloseTo(1.5, 6);
        expect(cost!.outputCost).toBeCloseTo(7.5, 6);
        expect(cost!.cachedInputCost).toBeCloseTo(0.15, 6);
      });

      // gemini-3.8-flash-tts: $0.50 input / $9 audio output until 2027-01-01, then $1 / $18.
      it.each([
        { now: "2026-12-31T23:59:59Z", inputCost: 0.5, outputCost: 9 },
        { now: "2027-01-01T00:00:00Z", inputCost: 1, outputCost: 18 },
      ])("prices a text-to-speech model at $now", ({ now, inputCost, outputCost }) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(now));
        const cost = new Model("gemini-3.8-flash-tts", "google", modelData).calculateCost({
          inputTokens: 1_000_000,
          outputTokens: 0,
          outputAudioTokens: 1_000_000,
        });
        expect(cost!.inputCost).toBeCloseTo(inputCost, 6);
        expect(cost!.outputCost).toBeCloseTo(outputCost, 6);
      });
    });
  });

  describe("static create", () => {
    it("returns the same instance when given a Model", () => {
      const original = new Model("gpt-4o");
      const result = Model.create(original);
      expect(result).toBe(original);
    });

    it("creates a new Model from a model name string", () => {
      const result = Model.create("gpt-4o");
      expect(result).toBeInstanceOf(Model);
      expect(result.getModel()).toBe("gpt-4o");
    });

    it("creates a new Model from a model string with explicit provider", () => {
      const result = Model.create("my-custom-model" as any, "ollama" as any);
      expect(result).toBeInstanceOf(Model);
      expect(result.getModel()).toBe("my-custom-model");
      expect(result.getProvider()).toBe("ollama");
    });

    it("accepts an explicit provider override", () => {
      const result = Model.create("gpt-4o", "anthropic" as any);
      expect(result.getProvider()).toBe("anthropic");
    });
  });

  describe("getProvider()", () => {
    it("returns the provider inferred from model registry", () => {
      const model = new Model("gpt-4o");
      expect(model.getProvider()).toBe("openai");
    });

    it("returns the explicit provider when passed", () => {
      const model = new Model("custom-model" as any, "ollama" as any);
      expect(model.getProvider()).toBe("ollama");
    });

    it("returns undefined for unknown model with no registry entry", () => {
      const model = new Model("nonexistent-model" as any);
      expect(model.getProvider()).toBeUndefined();
    });
  });

  describe("toString()", () => {
    it("returns a human-readable string for a model name", () => {
      const model = new Model("gpt-4o");
      expect(model.toString()).toContain("gpt-4o");
    });

    it("returns a human-readable string for a model with provider", () => {
      const model = new Model("my-model" as any, "ollama" as any);
      expect(model.toString()).toContain("my-model");
    });
  });
});

describe("promptResult()", () => {
  it("creates a PromptResult with output", () => {
    const result = promptResult({ output: "hello" });
    expect(result.output).toBe("hello");
    expect(result.toolCalls).toEqual([]);
  });

  it("defaults output to null when not provided", () => {
    const result = promptResult({});
    expect(result.output).toBeNull();
  });

  it("defaults toolCalls to empty array when not provided", () => {
    const result = promptResult({ output: "test" });
    expect(result.toolCalls).toEqual([]);
  });

  it("passes through optional fields", () => {
    const result = promptResult({
      output: "hi",
      usage: { inputTokens: 10, outputTokens: 5 },
      model: "gpt-4o",
    });
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(result.model).toBe("gpt-4o");
  });
});

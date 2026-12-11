import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { uploadFile, deleteFile, registerFileProvider, _resetForTests } from "./files.js";

const okProvider = {
  upload: vi.fn(async (_d: Uint8Array, mimeType: string) => ({ success: true as const, value: { kind: "providerFile" as const, provider: "fake", id: "F1", mimeType } })),
  delete: vi.fn(async () => ({ success: true as const, value: undefined })),
};

describe("files dispatch", () => {
  beforeEach(() => { _resetForTests(); });
  afterEach(() => { vi.clearAllMocks(); delete process.env.OPENAI_API_KEY; });

  const REJECTED = ["ollama", "openrouter", "deepinfra", "litellm", "openai-compat"];
  for (const p of REJECTED) {
    it(`uploadFile rejects ${p} (no Files API) with a message`, async () => {
      const res = await uploadFile({ kind: "base64", base64: "AAA", mimeType: "image/png" }, { provider: p });
      expect(res.success).toBe(false);
      if (!res.success) expect(res.error).toMatch(/no Files API/i);
    });
  }

  it("routes to a registered custom provider (custom providers self-manage auth)", async () => {
    registerFileProvider("fake", okProvider);
    const res = await uploadFile({ kind: "base64", base64: "AAA", mimeType: "text/csv" }, { provider: "fake" });
    expect(res.success).toBe(true);
    expect(okProvider.upload).toHaveBeenCalledWith(expect.any(Uint8Array), "text/csv", expect.anything());
  });

  it("opts.mimeType overrides the loaded mime", async () => {
    registerFileProvider("fake", okProvider);
    await uploadFile({ kind: "base64", base64: "AAA", mimeType: "text/csv" }, { provider: "fake", mimeType: "application/json" });
    expect(okProvider.upload).toHaveBeenCalledWith(expect.any(Uint8Array), "application/json", expect.anything());
  });

  it("fails when no mime can be determined", async () => {
    registerFileProvider("fake", okProvider);
    const res = await uploadFile({ kind: "bytes", data: new Uint8Array([1]), mimeType: "" } as any, { provider: "fake" });
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/MIME/i);
  });

  it("rejects an over-cap source (S1)", async () => {
    registerFileProvider("fake", okProvider);
    const big = Buffer.alloc(50).toString("base64");
    const res = await uploadFile({ kind: "base64", base64: big, mimeType: "application/pdf" }, { provider: "fake", maxBytes: 10 });
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/exceeds the maximum size/);
  });

  it("built-in requires a resolved key (openai with no key → Failure)", async () => {
    const res = await uploadFile({ kind: "base64", base64: "AAA", mimeType: "image/png" }, { provider: "openai" });
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/API key/i);
  });

  it("first-party built-ins are not registry-overridable", async () => {
    const custom = { upload: vi.fn(async () => ({ success: true as const, value: {} as any })), delete: vi.fn() };
    registerFileProvider("openai", custom);
    const res = await uploadFile({ kind: "base64", base64: "AAA", mimeType: "image/png" }, { provider: "openai" });
    expect(res.success).toBe(false);
    expect(custom.upload).not.toHaveBeenCalled();
  });

  it("deleteFile: unsupported provider → Failure; custom provider → success", async () => {
    registerFileProvider("fake", okProvider);
    expect((await deleteFile({ kind: "providerFile", provider: "ollama", id: "x" })).success).toBe(false);
    expect((await deleteFile({ kind: "providerFile", provider: "fake", id: "F1" })).success).toBe(true);
    expect(okProvider.delete).toHaveBeenCalled();
  });
});

// OpenAI refuses to read an uploaded file whose name has no extension, so
// uploadFile always gives the provider a name that has one when it can.
describe("uploadFile filename", () => {
  beforeEach(() => { _resetForTests(); registerFileProvider("fake", okProvider); });
  afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

  async function nameSent(source: any, opts: Record<string, unknown> = {}): Promise<string | undefined> {
    const res = await uploadFile(source, { provider: "fake", ...opts });
    expect(res.success).toBe(true);
    return okProvider.upload.mock.calls[0][2].filename;
  }

  it("names bytes with no filename after their MIME type", async () => {
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "application/pdf" })).toBe("upload.pdf");
    vi.clearAllMocks();
    expect(await nameSent({ kind: "base64", base64: "AAA", mimeType: "image/jpeg" })).toBe("upload.jpg");
    vi.clearAllMocks();
    expect(await nameSent({ kind: "base64", base64: "AAA", mimeType: "text/plain; charset=utf-8" })).toBe("upload.txt");
  });

  it("keeps a filename that has an extension", async () => {
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "application/pdf" }, { filename: "q3.pdf" })).toBe("q3.pdf");
  });

  it("adds the extension to a filename that has none", async () => {
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "text/csv" }, { filename: "sales" })).toBe("sales.csv");
  });

  it("uses a path's file name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "smoltalk-upload-"));
    const path = join(dir, "report.pdf");
    writeFileSync(path, new Uint8Array([1]));
    try {
      expect(await nameSent({ kind: "path", path })).toBe("report.pdf");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("uses a URL's last path segment", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/pdf" } }),
    );
    expect(await nameSent({ kind: "url", url: "https://example.com/docs/q3%20report?x=1" })).toBe("q3 report.pdf");
  });

  it("adds the MIME type's extension when the name's does not match it", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/pdf" } }),
    );
    expect(await nameSent({ kind: "url", url: "https://arxiv.org/pdf/2401.12345" })).toBe("2401.12345.pdf");
    vi.clearAllMocks();
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "text/csv" }, { filename: "report.v2" })).toBe("report.v2.csv");
    vi.clearAllMocks();
    const dir = mkdtempSync(join(tmpdir(), "smoltalk-upload-"));
    const path = join(dir, "dump.bin");
    writeFileSync(path, new Uint8Array([1]));
    try {
      expect(await nameSent({ kind: "path", path }, { mimeType: "application/pdf" })).toBe("dump.bin.pdf");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("keeps an extension that stands for the MIME type", async () => {
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "image/jpeg" }, { filename: "photo.jpeg" })).toBe("photo.jpeg");
    vi.clearAllMocks();
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "audio/mpeg" }, { filename: "talk.MPGA" })).toBe("talk.MPGA");
  });

  it("turns a slash decoded from the URL into an underscore", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/pdf" } }),
    );
    expect(await nameSent({ kind: "url", url: "https://example.com/a%2Fb%5Cc.pdf" })).toBe("a_b_c.pdf");
  });

  it("leaves the name alone when the MIME type has no known extension", async () => {
    expect(await nameSent({ kind: "bytes", data: new Uint8Array([1]), mimeType: "application/x-unknown" })).toBe("upload");
  });
});

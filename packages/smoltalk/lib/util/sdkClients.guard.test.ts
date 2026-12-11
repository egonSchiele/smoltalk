import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// createGoogleClient and createAnthropicClient pin the API versions smoltalk
// depends on (see their files). A client built anywhere else gets the SDK's
// default version, and the mocked tests cannot tell the difference.
const LIB = fileURLToPath(new URL("..", import.meta.url));

const FACTORIES: Record<string, string> = {
  "new GoogleGenAI(": "util/googleClient.ts",
  "new Anthropic(": "util/anthropicClient.ts",
};

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      files.push(path);
    }
  }
  return files;
}

describe("SDK client construction", () => {
  it("builds every Google and Anthropic client through its factory", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(LIB)) {
      const source = readFileSync(file, "utf8");
      const name = relative(LIB, file);
      for (const [construct, factory] of Object.entries(FACTORIES)) {
        if (source.includes(construct) && name !== factory) {
          offenders.push(`${name} uses ${construct}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

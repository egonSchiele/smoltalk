import { GoogleGenAI } from "@google/genai";

/**
 * Every Google request goes through this client, so the API version is chosen
 * in one place. @google/genai 3.x defaults to v1, which does not know the
 * transcription models or settings and lacks other features smoltalk uses.
 */
export function createGoogleClient(
  apiKey: string,
  headers: Record<string, string> = {},
): GoogleGenAI {
  return new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta", headers } });
}

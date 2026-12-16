import { env, exports } from "cloudflare:workers";
import { CLIENT_HEADER } from "../src/constants";

export const URL = "https://reports.test/v1/reports";
export const grid = "530070000600195000098000060800060003400803001700020006060000280000419005000080079";

export function report(overrides: Record<string, unknown> = {}) {
  return {
    schema: 2,
    id: crypto.randomUUID().toUpperCase(),
    appVersion: "0.4",
    platform: "iOS",
    day: "2026-12-06",
    kind: "random",
    puzzle: grid,
    difficulty: 3,
    hardest: "nakedPair",
    seconds: 412.5,
    mistakes: 1,
    hintsUsed: 0,
    moves: [
      { technique: "hiddenSingleBox", seconds: 4.2, at: 4.2, mistakes: 0, applied: false },
      { technique: "nakedPair", seconds: 30, at: 34.2, mistakes: 1, hintLevel: 1, applied: false, extra: "dropped" },
    ],
    solverLevel: "medium2",
    ...overrides,
  };
}

export async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function post(body: unknown, { zip = true, token = env.CLIENT_TOKEN } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers[CLIENT_HEADER] = token;
  if (zip) headers["Content-Encoding"] = "gzip";
  return exports.default.fetch(new Request(URL, { method: "POST", headers, body: zip ? await gzip(text) : text }));
}


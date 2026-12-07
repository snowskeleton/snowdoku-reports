import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { CLIENT_HEADER } from "../src/index";

const URL = "https://reports.test/v1/reports";
const grid = "530070000600195000098000060800060003400803001700020006060000280000419005000080079";

function report(overrides: Record<string, unknown> = {}) {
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

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function post(body: unknown, { zip = true, token = env.CLIENT_TOKEN } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers[CLIENT_HEADER] = token;
  if (zip) headers["Content-Encoding"] = "gzip";
  return exports.default.fetch(new Request(URL, { method: "POST", headers, body: zip ? await gzip(text) : text }));
}

const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM reports").first<{ n: number }>())!.n;

describe("POST /v1/reports", () => {
  beforeEach(async () => {
    await env.DB.exec("DELETE FROM reports");
  });

  it("stores a gzipped batch, one row per report", async () => {
    const a = report(), b = report({ kind: "drill", start: grid, drillTechnique: "xWing", solverLevel: null });
    const res = await post([a, b]);
    expect(res.status).toBe(200);
    const out = await res.json<{ accepted: string[]; stored: string[]; rejected: unknown[] }>();
    expect(out.stored).toEqual([a.id.toLowerCase(), b.id.toLowerCase()]);
    expect(out.accepted).toEqual(out.stored);
    expect(out.rejected).toEqual([]);
    const row = await env.DB.prepare("SELECT * FROM reports WHERE id = ?").bind(a.id.toLowerCase()).first<Record<string, unknown>>();
    expect(row).toMatchObject({ schema: 2, app_version: "0.4", platform: "iOS", day: "2026-12-06", kind: "random",
                                difficulty: 3, hardest: "nakedPair", solver_level: "medium2", seconds: 412.5,
                                mistakes: 1, hints_used: 0, move_count: 2, start: null, drill_technique: null });
    const moves = JSON.parse(row!.moves as string);
    expect(moves[1]).toEqual({ technique: "nakedPair", seconds: 30, at: 34.2, mistakes: 1, applied: false, hintLevel: 1 });
    const drill = await env.DB.prepare("SELECT kind, start, drill_technique, solver_level FROM reports WHERE id = ?")
      .bind(b.id.toLowerCase()).first();
    expect(drill).toEqual({ kind: "drill", start: grid, drill_technique: "xWing", solver_level: null });
  });

  it("counts a duplicate once and still acknowledges it", async () => {
    const a = report();
    await post([a]);
    const res = await post([a, a]);
    const out = await res.json<{ accepted: string[]; stored: string[]; duplicate: string[] }>();
    expect(out.stored).toEqual([]);
    expect(out.duplicate).toEqual([a.id.toLowerCase()]);
    expect(out.accepted).toEqual([a.id.toLowerCase()]);
    expect(await count()).toBe(1);
  });

  it("rejects malformed reports one by one and keeps the good ones", async () => {
    const good = report();
    const badPuzzle = report({ puzzle: "123" });
    const badLevel = report({ solverLevel: "grandmaster" });
    const badMove = report({ moves: [{ technique: "x", seconds: -1, at: 0, mistakes: 0, applied: false }] });
    const future = report({ schema: 99 });
    const res = await post([good, badPuzzle, "nonsense", badLevel, badMove, future]);
    expect(res.status).toBe(200);
    const out = await res.json<{ accepted: string[]; rejected: { id: string | null; error: string }[] }>();
    expect(out.accepted).toEqual([good.id.toLowerCase()]);
    expect(out.rejected).toEqual([
      { id: badPuzzle.id, error: "bad puzzle" },
      { id: null, error: "not an object" },
      { id: badLevel.id, error: "bad solverLevel" },
      { id: badMove.id, error: "bad seconds" },
      { id: future.id, error: "unsupported schema" },
    ]);
    expect(await count()).toBe(1);
  });

  it("rejects too many moves", async () => {
    const moves = Array.from({ length: 101 }, () => ({ technique: "nakedSingle", seconds: 1, at: 1, mistakes: 0, applied: false }));
    const out = await (await post([report({ moves })])).json<{ rejected: { error: string }[] }>();
    expect(out.rejected[0].error).toBe("too many moves");
  });

  it("rejects bodies that are not a batch", async () => {
    expect((await post("{ nope")).status).toBe(400);
    expect((await post({ reports: [] })).status).toBe(400);
    const notGzip = new Uint8Array([0x1f, 0x8b, 1, 2, 3, 4, 5]);
    const res = await exports.default.fetch(new Request(URL, {
      method: "POST", headers: { [CLIENT_HEADER]: env.CLIENT_TOKEN, "Content-Encoding": "gzip" }, body: notGzip }));
    expect(res.status).toBe(400);
  });

  it("refuses oversize batches and bodies", async () => {
    const big = Array.from({ length: 101 }, () => report());
    expect((await post(big)).status).toBe(413);
    // A small gzip that inflates past the cap.
    const bomb = "[" + " ".repeat(3 * 1024 * 1024) + "]";
    expect((await post(bomb)).status).toBe(413);
    // Too big even before inflating (random bytes don't compress).
    const noise = new Uint8Array(300 * 1024);
    for (let i = 0; i < noise.length; i += 65536) crypto.getRandomValues(noise.subarray(i, i + 65536));
    const res = await exports.default.fetch(new Request(URL, { method: "POST", headers: { [CLIENT_HEADER]: env.CLIENT_TOKEN }, body: noise }));
    expect(res.status).toBe(413);
    expect(await count()).toBe(0);
  });

  it("accepts plain JSON too", async () => {
    const out = await (await post([report()], { zip: false })).json<{ stored: string[] }>();
    expect(out.stored).toHaveLength(1);
  });

  it("needs the app's header", async () => {
    expect((await post([report()], { token: "" })).status).toBe(403);
    expect((await post([report()], { token: "wrong" })).status).toBe(403);
  });

  it("stores no request details", async () => {
    const cols = await env.DB.prepare("SELECT name FROM pragma_table_info('reports')").all<{ name: string }>();
    expect(cols.results.map((c) => c.name).filter((n) => /ip|header|agent|received|created/i.test(n))).toEqual([]);
  });
});

describe("other routes", () => {
  it("answers health checks", async () => {
    const res = await exports.default.fetch("https://reports.test/v1/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("404s and 405s", async () => {
    expect((await exports.default.fetch("https://reports.test/")).status).toBe(404);
    expect((await exports.default.fetch(URL)).status).toBe(405);
  });
});

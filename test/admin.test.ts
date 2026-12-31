import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_REJECTIONS } from "../src/constants";
import { grid, post, report } from "./helpers";

const ADMIN = "https://reports.test/v1/admin";

async function admin(path: string, { token = env.ADMIN_TOKEN as string | null, method = "GET" } = {}) {
  const headers: Record<string, string> = {};
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  return exports.default.fetch(new Request(`${ADMIN}${path}`, { method, headers }));
}

const get = async <T>(path: string) => {
  const res = await admin(path);
  expect(res.status).toBe(200);
  return res.json<T>();
};

beforeEach(async () => {
  await env.DB.exec("DELETE FROM reports");
  await env.DB.exec("DELETE FROM rejections");
});

describe("schema 5: guided and autoFilled", () => {
  const row = async (id: string) =>
    (await env.DB.prepare("SELECT guided, auto_filled FROM reports WHERE id = ?").bind(id.toLowerCase())
      .first<{ guided: number | null; auto_filled: number | null }>())!;

  it("stores both, and leaves them NULL for older schemas", async () => {
    const guided = report({ schema: 5, guided: true, autoFilled: 0 }), finished = report({ schema: 5, guided: false, autoFilled: 14 });
    const none = report({ schema: 5 }), old = report({ schema: 4, guided: true, autoFilled: 3 });
    const out = await (await post([guided, finished, none, old])).json<{ stored: string[] }>();
    expect(out.stored).toHaveLength(4);
    expect(await row(guided.id)).toEqual({ guided: 1, auto_filled: 0 });
    expect(await row(finished.id)).toEqual({ guided: 0, auto_filled: 14 });
    expect(await row(none.id)).toEqual({ guided: null, auto_filled: null });
    expect(await row(old.id)).toEqual({ guided: null, auto_filled: null });
  });

  it("rejects bad values", async () => {
    const bad = [
      ...[1, "true", 0].map((g) => report({ schema: 5, guided: g })),
      ...[-1, 82, 2.5, "3", true].map((a) => report({ schema: 5, autoFilled: a })),
    ];
    const out = await (await post(bad)).json<{ stored: string[]; rejected: { error: string }[] }>();
    expect(out.stored).toEqual([]);
    expect(out.rejected.map((r) => r.error)).toEqual([...Array(3).fill("bad guided"), ...Array(5).fill("bad autoFilled")]);
  });

  it("exports them, counts them in stats, and filters guided games out", async () => {
    const g = report({ schema: 5, guided: true }), f = report({ schema: 5, guided: false, autoFilled: 12 }), plain = report();
    await post([g, f, plain]);
    const { reports } = await get<{ reports: Record<string, unknown>[] }>("/reports");
    const byId = (id: string) => reports.find((r) => r.id === id)!;
    expect(byId(g.id)).toMatchObject({ schema: 5, guided: true });
    expect("autoFilled" in byId(g.id)).toBe(false);
    expect(byId(f.id)).toMatchObject({ guided: false, autoFilled: 12 });
    expect("guided" in byId(plain.id) || "autoFilled" in byId(plain.id)).toBe(false);

    const all = await get<{ total: number; guided: number; autoFilledGames: number }>("/stats");
    expect(all).toMatchObject({ total: 3, guided: 1, autoFilledGames: 1 });
    expect(await get("/stats?unguided=1")).toMatchObject({ total: 2, guided: 0, autoFilledGames: 1 });
    expect((await get<{ reports: unknown[] }>("/reports?unguided=1")).reports).toHaveLength(2);
    expect((await get<{ reports: unknown[] }>("/reports?order=recent&unguided=1")).reports).toHaveLength(2);
  });
});

describe("schema 6: the cell each move filled", () => {
  const move = (cell?: unknown) => ({ technique: "nakedSingle", seconds: 1, at: 1, mistakes: 0, applied: false, cell });

  it("stores it, and leaves it out when missing or from an older schema", async () => {
    const r = report({ schema: 6, moves: [move(0), move(80), move(null), move()] }), old = report({ schema: 5, moves: [move(3)] });
    const out = await (await post([r, old])).json<{ stored: string[] }>();
    expect(out.stored).toHaveLength(2);
    const cells = async (id: string) => {
      const row = await env.DB.prepare("SELECT moves FROM reports WHERE id = ?").bind(id.toLowerCase()).first<{ moves: string }>();
      return JSON.parse(row!.moves).map((m: { cell?: number }) => m.cell);
    };
    expect(await cells(r.id)).toEqual([0, 80, undefined, undefined]);
    expect(await cells(old.id)).toEqual([undefined]);
  });

  it("rejects a cell off the board", async () => {
    const bad = [-1, 81, 2.5, "3"].map((c) => report({ schema: 6, moves: [move(c)] }));
    const out = await (await post(bad)).json<{ rejected: { error: string }[] }>();
    expect(out.rejected.map((r) => r.error)).toEqual(Array(4).fill("bad cell"));
  });
});

describe("schema 4: channel", () => {
  const channel = async (id: string) =>
    (await env.DB.prepare("SELECT channel FROM reports WHERE id = ?").bind(id.toLowerCase()).first<{ channel: string | null }>())!.channel;

  it("stores which build sent the report", async () => {
    const dbg = report({ schema: 4, channel: "debug" }), tf = report({ schema: 4, channel: "testflight" });
    const none = report({ schema: 4 }), old = report({ schema: 3, channel: "debug" });
    const out = await (await post([dbg, tf, none, old])).json<{ stored: string[] }>();
    expect(out.stored).toHaveLength(4);
    expect(await channel(dbg.id)).toBe("debug");
    expect(await channel(tf.id)).toBe("testflight");
    expect(await channel(none.id)).toBeNull();
    expect(await channel(old.id)).toBeNull(); // schema 3 had no channel
  });

  it("rejects an unknown channel", async () => {
    const out = await (await post([report({ schema: 4, channel: "sideload" })])).json<{ rejected: { error: string }[] }>();
    expect(out.rejected.map((r) => r.error)).toEqual(["bad channel"]);
  });
});

describe("rejections", () => {
  it("keeps rejected reports with their readable fields, counted when sent again", async () => {
    const bad = report({ schema: 4, channel: "debug", appVersion: "0.2", puzzle: "nope" });
    await post([bad, report()]);
    await post([bad]);
    const rows = await env.DB.prepare("SELECT * FROM rejections").all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      report_id: bad.id.toLowerCase(), error: "bad puzzle", schema: 4, app_version: "0.2", platform: "iOS",
      channel: "debug", day: "2026-12-06", count: 2,
    });
    expect(JSON.parse(rows.results[0].sample as string).puzzle).toBe("nope");
  });

  it("stores only well-formed fields of a rejected report", async () => {
    await post([{ id: "x", appVersion: "<script>", platform: "Windows", day: "yesterday", channel: "pirate" }]);
    const row = await env.DB.prepare("SELECT * FROM rejections").first();
    expect(row).toMatchObject({ report_id: null, schema: null, app_version: null, platform: null, channel: null, day: null });
  });

  it("records requests it couldn't read", async () => {
    await post("{not json");
    await post("{not json");
    await post({ not: "an array" });
    const rows = await env.DB.prepare("SELECT error, count FROM rejections ORDER BY error").all();
    expect(rows.results).toEqual([
      { error: "bad json", count: 2 },
      { error: "expected an array of reports", count: 1 },
    ]);
  });

  it("records nothing from requests without the app's header", async () => {
    await post("{not json", { token: "" });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM rejections").first<{ n: number }>())!.n).toBe(0);
  });

  it("stops adding rows at the cap, but keeps counting known ones", async () => {
    const known = report({ puzzle: "known" });
    await post([known]);
    // Fill up to the cap directly; posting thousands of reports would be slow.
    const fill = env.DB.prepare("INSERT INTO rejections (key, error) VALUES (?, 'filler')");
    const keys = Array.from({ length: MAX_REJECTIONS - 1 }, (_, i) => fill.bind(`filler-${i}`));
    for (let i = 0; i < keys.length; i += 500) await env.DB.batch(keys.slice(i, i + 500));
    await post([known, report({ puzzle: "new" })]);
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM rejections").first<{ n: number }>())!.n;
    expect(n).toBe(MAX_REJECTIONS);
    const row = await env.DB.prepare("SELECT count FROM rejections WHERE report_id = ?").bind(known.id.toLowerCase()).first();
    expect(row).toEqual({ count: 2 });
  });
});

describe("admin API", () => {
  it("needs the admin token", async () => {
    expect((await admin("/stats", { token: null })).status).toBe(401);
    expect((await admin("/stats", { token: "wrong" })).status).toBe(401);
    expect((await admin("/stats", { token: env.CLIENT_TOKEN })).status).toBe(401);
    expect((await admin("/nothing")).status).toBe(404);
    expect((await admin("/stats", { method: "POST" })).status).toBe(405);
  });

  it("is off without the secret", async () => {
    const { default: worker } = await import("../src/index");
    const res = await worker.fetch(
      new Request(`${ADMIN}/stats`, { headers: { Authorization: "Bearer " } }),
      { ...env, ADMIN_TOKEN: undefined } as never,
      {} as never,
    );
    expect(res.status).toBe(404);
  });

  it("summarizes the reports, filtered by channel", async () => {
    await post([
      report({ schema: 4, channel: "debug", rating: 5, difficulty: 2, seconds: 100 }),
      report({ schema: 4, channel: "debug", rating: 3, difficulty: 2, seconds: 300 }),
      report({ schema: 4, channel: "app_store", difficulty: 5, day: "2026-12-07" }),
      report({ schema: 3 }),
      report({ puzzle: "bad" }),
    ]);
    type Stats = {
      total: number; rated: number; avgRating: number; lastDay: string;
      ratings: { rating: number; count: number }[]; channels: { channel: string | null; count: number }[];
      difficulties: { difficulty: number; count: number; avgSeconds: number }[];
      days: { day: string; count: number }[]; rejections: { total: number; distinct: number };
    };
    const all = await get<Stats>("/stats");
    expect(all).toMatchObject({ total: 4, rated: 2, avgRating: 4, lastDay: "2026-12-07" });
    expect(all.ratings).toEqual([{ rating: 3, count: 1 }, { rating: 5, count: 1 }]);
    expect(all.channels).toEqual([{ channel: "debug", count: 2 }, { channel: null, count: 1 }, { channel: "app_store", count: 1 }]);
    expect(all.days[0]).toEqual({ day: "2026-12-07", count: 1 });
    expect(all.rejections).toEqual({ total: 1, distinct: 1 });

    const debug = await get<Stats>("/stats?channel=debug");
    expect(debug.total).toBe(2);
    expect(debug.difficulties).toMatchObject([{ difficulty: 2, count: 2, avgSeconds: 200 }]);
    expect(debug.channels).toHaveLength(3); // still lists every channel
    expect((await get<Stats>("/stats?channel=none")).total).toBe(1);
    expect((await admin("/stats?channel=nope")).status).toBe(400);
  });

  it("pages through reports in the app's own shape", async () => {
    const sent = [
      report({ schema: 4, channel: "testflight", rating: 4, kind: "drill", start: grid, drillTechnique: "xWing" }),
      ...Array.from({ length: 4 }, () => report()),
    ];
    await post(sent);
    const seen: Record<string, unknown>[] = [];
    let after = "";
    for (let pages = 0; pages < 10; pages++) {
      const page = await get<{ reports: Record<string, unknown>[]; next: string | null }>(`/reports?limit=2&after=${after}`);
      seen.push(...page.reports);
      if (!page.next) break;
      after = page.next;
    }
    expect(seen.map((r) => r.id).sort()).toEqual(sent.map((r) => r.id).sort());
    const first = seen.find((r) => r.id === sent[0].id)!;
    const { moves: _, ...expected } = sent[0];
    expect(first).toMatchObject(expected);
    expect(first).toMatchObject({ rating: 4, channel: "testflight", drillTechnique: "xWing" });
    const plain = seen.find((r) => r.id === sent[1].id)!;
    expect("rating" in plain || "channel" in plain || "start" in plain).toBe(false);
  });

  it("lists recent reports by day, and filters", async () => {
    await post([report({ day: "2026-12-01" }), report({ day: "2026-12-09", schema: 4, channel: "debug" }), report({ day: "2026-12-05" })]);
    const recent = await get<{ reports: { day: string }[] }>("/reports?order=recent&limit=2");
    expect(recent.reports.map((r) => r.day)).toEqual(["2026-12-09", "2026-12-05"]);
    expect((await get<{ reports: unknown[] }>("/reports?since=2026-12-05")).reports).toHaveLength(2);
    expect((await get<{ reports: unknown[] }>("/reports?channel=debug")).reports).toHaveLength(1);
    expect((await admin("/reports?since=soon")).status).toBe(400);
    expect((await admin("/reports?limit=0")).status).toBe(400);
  });

  it("lists and clears rejections", async () => {
    await post([report({ schema: 4, channel: "debug", puzzle: "bad" })]);
    const list = await get<{ rejections: Record<string, unknown>[] }>("/rejections");
    expect(list.rejections).toHaveLength(1);
    expect(list.rejections[0]).toMatchObject({ error: "bad puzzle", channel: "debug", count: 1, appVersion: "0.4" });
    expect(await (await admin("/rejections", { method: "DELETE" })).json()).toEqual({ deleted: 1 });
    expect((await get<{ rejections: unknown[] }>("/rejections")).rejections).toEqual([]);
  });
});

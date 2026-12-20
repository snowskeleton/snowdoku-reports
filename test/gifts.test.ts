import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { CLIENT_HEADER } from "../src/constants";
import { CODE, newCode, problem } from "../src/gifts";

const BASE = "https://reports.test";

interface Gift {
  code: string; url: string; note: string | null; created: string; expires: string | null; revoked: boolean; redeemed: number;
  maxRedeems: number | null;
}

const fetch = (path: string, init: RequestInit = {}) => exports.default.fetch(new Request(`${BASE}${path}`, init));

const admin = (path: string, method = "GET", body?: unknown, token: string | null = env.ADMIN_TOKEN as string) =>
  fetch(`/v1/admin${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const app = (path: string, method = "GET", client: string | null = env.CLIENT_TOKEN) =>
  fetch(`/v1/gifts/${path}`, { method, headers: client ? { [CLIENT_HEADER]: client } : {} });

async function create(body: unknown = {}): Promise<Gift> {
  const res = await admin("/gifts", "POST", body);
  expect(res.status).toBe(201);
  return res.json<Gift>();
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeEach(async () => {
  await env.DB.exec("DELETE FROM gifts");
});

describe("codes", () => {
  it("are 16 characters with no look-alikes, and differ", () => {
    const codes = new Set(Array.from({ length: 200 }, newCode));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(CODE);
  });

  it("expire after their last day", () => {
    const g = { code: "x", note: null, created: "2026-12-01", expires: "2026-12-20", revoked: 0, redeemed: 0, max_redeems: null };
    expect(problem(g, { day: "2026-12-20" })).toBeNull();
    expect(problem(g, { day: "2026-12-21" })).toBe("expired");
    expect(problem({ ...g, expires: null }, { day: "2099-01-01" })).toBeNull();
    expect(problem({ ...g, revoked: 1 }, { day: "2026-12-01" })).toBe("revoked");
    const full = { ...g, expires: null, redeemed: 2, max_redeems: 2 };
    expect(problem(full)).toBeNull();
    expect(problem(full, { redeeming: true })).toBe("used up");
    expect(problem({ ...full, redeemed: 1 }, { redeeming: true })).toBeNull();
    expect(problem(null)).toBe("unknown");
  });
});

describe("admin", () => {
  it("makes forever and expiring gifts, and lists them", async () => {
    const forever = await create({ note: "  Mom " });
    expect(forever).toMatchObject({ note: "Mom", expires: null, revoked: false, redeemed: 0, maxRedeems: null });
    expect(forever.url).toBe(`${BASE}/gift/${forever.code}`);
    const until = await create({ expires: day(30) });
    expect(until).toMatchObject({ note: null, expires: day(30) });
    const { gifts } = await (await admin("/gifts")).json<{ gifts: Gift[] }>();
    expect(gifts.map((g) => g.code).sort()).toEqual([forever.code, until.code].sort());
  });

  it("refuses bad input", async () => {
    const bad = [{ expires: "soon" }, { expires: day(-1) }, { expires: 5 }, { note: "x".repeat(201) }, [1],
                 { maxRedeems: 0 }, { maxRedeems: 1.5 }, { maxRedeems: "3" }, { maxRedeems: 100_001 }];
    for (const body of bad) {
      expect((await admin("/gifts", "POST", body)).status).toBe(400);
    }
  });

  it("needs the admin token", async () => {
    expect((await admin("/gifts", "GET", undefined, null)).status).toBe(401);
    expect((await admin("/gifts", "POST", {}, "wrong")).status).toBe(401);
  });

  it("revokes", async () => {
    const g = await create();
    expect((await admin(`/gifts/${g.code}`, "DELETE")).status).toBe(200);
    expect((await admin(`/gifts/nope`, "DELETE")).status).toBe(404);
    const { gifts } = await (await admin("/gifts")).json<{ gifts: Gift[] }>();
    expect(gifts[0].revoked).toBe(true);
  });
});

describe("the app", () => {
  it("redeems and checks a gift, counting only redeems", async () => {
    const g = await create({ expires: day(10) });
    const res = await app(`${g.code}/redeem`, "POST");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: g.code, expires: day(10) });
    expect(await (await app(g.code.toUpperCase())).json()).toEqual({ code: g.code, expires: day(10) });
    const { gifts } = await (await admin("/gifts")).json<{ gifts: Gift[] }>();
    expect(gifts[0].redeemed).toBe(1);
  });

  it("answers 404 for unknown codes and 410 for revoked or expired ones", async () => {
    expect((await app("23456789abcdefgh")).status).toBe(404);
    expect((await app("not-a-code/redeem", "POST")).status).toBe(404);
    const g = await create();
    await admin(`/gifts/${g.code}`, "DELETE");
    const revoked = await app(`${g.code}/redeem`, "POST");
    expect(revoked.status).toBe(410);
    expect(await revoked.json()).toEqual({ error: "revoked" });
    const old = newCode();
    await env.DB.prepare("INSERT INTO gifts (code, created, expires) VALUES (?, '2026-01-01', '2026-01-31')").bind(old).run();
    expect(await (await app(old)).json()).toEqual({ error: "expired" });
  });

  it("stops new redeems at the cap, but never re-checks", async () => {
    const g = await create({ maxRedeems: 2 });
    expect(g.maxRedeems).toBe(2);
    expect((await app(g.code)).status).toBe(200); // polling doesn't count
    expect((await app(`${g.code}/redeem`, "POST")).status).toBe(200);
    expect((await app(`${g.code}/redeem`, "POST")).status).toBe(200);
    const third = await app(`${g.code}/redeem`, "POST");
    expect(third.status).toBe(410);
    expect(await third.json()).toEqual({ error: "used up" });
    expect((await app(g.code)).status).toBe(200); // those who have it keep it
    const { gifts } = await (await admin("/gifts")).json<{ gifts: Gift[] }>();
    expect(gifts[0].redeemed).toBe(2);
    const page = await (await fetch(`/gift/${g.code}`)).text();
    expect(page).toContain("used up");
    expect(page).not.toContain("snowdoku://");
  });

  it("needs the client header and the right method", async () => {
    const g = await create();
    expect((await app(g.code, "GET", null)).status).toBe(403);
    expect((await app(g.code, "POST")).status).toBe(405);
    expect((await app(`${g.code}/redeem`, "GET")).status).toBe(405);
  });
});

describe("pages", () => {
  it("shows a gift page with a way into the app", async () => {
    const g = await create({ expires: "2099-03-20" });
    const res = await fetch(`/gift/${g.code}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`snowdoku://gift/${g.code}`);
    expect(html).toContain("until March 20, 2099");
    expect(html).toContain("apps.apple.com");
  });

  it("says when a link doesn't work", async () => {
    const res = await fetch("/gift/<script>");
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("snowdoku://");
  });

  it("serves the apple-app-site-association file", async () => {
    const res = await fetch("/.well-known/apple-app-site-association");
    expect(res.headers.get("Content-Type")).toBe("application/json");
    const body = await res.json<{ applinks: { details: { appIDs: string[]; components: unknown[] }[] } }>();
    expect(body.applinks.details[0].appIDs).toEqual(["PK7HCG46US.net.snowskeleton.snowdoku"]);
    expect(body.applinks.details[0].components).toEqual([{ "/": "/gift/*" }]);
  });
});

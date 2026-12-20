// Gift links: a link that unlocks Snowdoku without ads and without a subscription. The developer makes
// them through the admin API; the app checks them here.
//
//   https://reports.lyonslabs.net/gift/<code>   the link people get. Opens the app (a universal link,
//                                               through /.well-known/apple-app-site-association); without
//                                               the app, a page with a button into it and the App Store.
//   POST /v1/gifts/<code>/redeem                the app takes the gift: its last day (or null), counted
//   GET  /v1/gifts/<code>                       the app checks it again later, uncounted
//
// Both answer 404 for a code that never existed and 410 for one that expired or was revoked. Like the
// reports, nothing about who asked is stored.

import { CLIENT_HEADER } from "./constants";

export interface GiftEnv {
  DB: D1Database;
  LIMITER?: RateLimit;
  CLIENT_TOKEN: string;
}

/** The app's App ID (team and bundle), for universal links. */
export const APP_ID = "PK7HCG46US.net.snowskeleton.snowdoku";
export const APP_STORE_URL = "https://apps.apple.com/app/id6839805704";

/** Codes: 16 characters from an alphabet without look-alikes (no 0/o, 1/l/i), 80 random bits. */
const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"; // 31 letters; rejection sampling keeps them even
export const CODE = /^[23456789abcdefghjkmnpqrstuvwxyz]{16}$/;

export function newCode(): string {
  let out = "";
  while (out.length < 16) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 31 * 8 && out.length < 16) out += ALPHABET[b % 31];
    }
  }
  return out;
}

export interface GiftRow {
  code: string;
  note: string | null;
  created: string;
  expires: string | null;
  revoked: number;
  redeemed: number;
}

export const today = () => new Date().toISOString().slice(0, 10);

/** Why a gift doesn't work, or null when it does. */
export function problem(g: GiftRow | null, day = today()): "unknown" | "revoked" | "expired" | null {
  if (!g) return "unknown";
  if (g.revoked) return "revoked";
  if (g.expires !== null && g.expires < day) return "expired";
  return null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const find = (db: D1Database, code: string) =>
  db.prepare("SELECT * FROM gifts WHERE code = ?").bind(code).first<GiftRow>();

/** `/v1/gifts/<code>` and `/v1/gifts/<code>/redeem`, from the app. */
export async function handleGift(request: Request, env: GiftEnv, pathname: string): Promise<Response> {
  if (request.headers.get(CLIENT_HEADER) !== env.CLIENT_TOKEN) return json({ error: "unknown client" }, 403);
  const m = /^\/v1\/gifts\/([^/]+)(\/redeem)?$/.exec(pathname);
  if (!m) return json({ error: "not found" }, 404);
  const redeem = m[2] !== undefined;
  if (redeem ? request.method !== "POST" : request.method !== "GET") return json({ error: "method not allowed" }, 405);
  if (env.LIMITER) {
    // Keeps codes from being guessed. Counted at the edge for a minute; the address is never stored.
    const { success } = await env.LIMITER.limit({ key: `gift|${request.headers.get("CF-Connecting-IP") ?? "unknown"}` });
    if (!success) return json({ error: "slow down" }, 429);
  }
  const code = m[1].toLowerCase();
  const gift = CODE.test(code) ? await find(env.DB, code) : null;
  const why = problem(gift);
  if (why) return json({ error: why }, why === "unknown" ? 404 : 410);
  if (redeem) await env.DB.prepare("UPDATE gifts SET redeemed = redeemed + 1 WHERE code = ?").bind(code).run();
  return json({ code, expires: gift!.expires });
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const longDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });

/** `/gift/<code>`: what a browser shows when the link didn't open the app (no app, or opened elsewhere). */
export async function giftPage(env: GiftEnv, code: string): Promise<Response> {
  code = code.toLowerCase();
  const gift = CODE.test(code) ? await find(env.DB, code) : null;
  const why = problem(gift);
  const lead = why === null
    ? gift!.expires === null ? "Snowdoku without ads, for good." : `Snowdoku without ads, until ${longDay(gift!.expires)}.`
    : why === "unknown" ? "This gift link doesn't work." : `This gift has ${why === "expired" ? "expired" : "ended"}.`;
  const open = why === null
    ? `<a class="button" href="snowdoku://gift/${escape(code)}">Open in Snowdoku</a>\n<p class="small">No Snowdoku yet? Get it first, then come back and open this link again.</p>`
    : "";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>A Snowdoku gift</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 17px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 28em; margin: 3em auto; padding: 0 1em; text-align: center; }
  h1 { font-size: 1.8em; margin-bottom: 0.2em; }
  .button { display: inline-block; margin: 1em 0.3em 0; padding: 0.7em 1.4em; border-radius: 999px; background: #2f6fd6; color: white; text-decoration: none; font-weight: 600; }
  .button.plain { background: transparent; color: #2f6fd6; border: 1.5px solid #2f6fd6; }
  .small { font-size: 0.85em; opacity: 0.7; }
</style>
</head>
<body>
<h1>A gift for you</h1>
<p>${escape(lead)}</p>
${open}
<a class="button plain" href="${APP_STORE_URL}">Get Snowdoku</a>
</body>
</html>
`;
  return new Response(html, {
    status: gift ? 200 : 404,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** Universal links: `/gift/*` on this domain opens the app when it's installed. */
export function appSiteAssociation(): Response {
  const body = { applinks: { details: [{ appIDs: [APP_ID], components: [{ "/": "/gift/*" }] }] } };
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
  });
}

// Admin side (behind the admin token, routed from admin.ts).

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const toGift = (g: GiftRow, origin: string) => ({
  code: g.code,
  url: `${origin}/gift/${g.code}`,
  note: g.note,
  created: g.created,
  expires: g.expires,
  revoked: g.revoked === 1,
  redeemed: g.redeemed,
});

/** `GET /v1/admin/gifts`: every gift, newest first. `POST`: a new one, from `{ expires?: day | null, note?: string }`. */
export async function adminGifts(request: Request, env: GiftEnv, origin: string): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    const rows = await env.DB.prepare("SELECT * FROM gifts ORDER BY created DESC, code").all<GiftRow>();
    return json({ gifts: rows.results.map((g) => toGift(g, origin)) });
  }
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  let input: { expires?: unknown; note?: unknown };
  try {
    input = (await request.json()) ?? {};
  } catch {
    return json({ error: "bad json" }, 400);
  }
  if (typeof input !== "object" || Array.isArray(input)) return json({ error: "bad json" }, 400);
  const expires = input.expires ?? null;
  if (expires !== null && (typeof expires !== "string" || !DAY.test(expires) || isNaN(Date.parse(expires))))
    return json({ error: "expires takes a day, YYYY-MM-DD, or null" }, 400);
  if (expires !== null && expires < today()) return json({ error: "expires is in the past" }, 400);
  const note = input.note ?? null;
  if (note !== null && (typeof note !== "string" || note.length > 200)) return json({ error: "note is up to 200 characters" }, 400);
  const row: GiftRow = { code: newCode(), note: note?.trim() || null, created: today(), expires, revoked: 0, redeemed: 0 };
  await env.DB.prepare("INSERT INTO gifts (code, note, created, expires) VALUES (?, ?, ?, ?)")
    .bind(row.code, row.note, row.created, row.expires).run();
  return json(toGift(row, origin), 201);
}

/** `DELETE /v1/admin/gifts/<code>`: revokes it. The row stays, so the list still shows it. */
export async function adminGift(request: Request, env: GiftEnv, code: string): Promise<Response> {
  if (request.method !== "DELETE") return json({ error: "method not allowed" }, 405);
  const res = await env.DB.prepare("UPDATE gifts SET revoked = 1 WHERE code = ?").bind(code.toLowerCase()).run();
  return res.meta.changes ? json({ revoked: code.toLowerCase() }) : json({ error: "not found" }, 404);
}

// Collects Snowdoku solve reports into D1. It stores the reports and nothing about who sent them:
// no IP addresses, no headers, no receive times. Reports it turns away are kept too (`rejections`), so
// a bad app build shows up. The developer reads both through the admin API (src/admin.ts).

import { handleAdmin } from "./admin";
import { appSiteAssociation, giftPage, handleGift } from "./gifts";
import { CLIENT_HEADER, MAX_REJECTIONS, PRIVACY_POLICY_URL } from "./constants";
import { Invalid, LIMITS, rejectionInfo, reportId, toRow, type Row } from "./validate";

export interface Env {
  DB: D1Database;
  LIMITER?: RateLimit;
  CLIENT_TOKEN: string;
  /** Secret (`wrangler secret put ADMIN_TOKEN`) for the admin API; unset turns it off. */
  ADMIN_TOKEN?: string;
}


const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const error = (status: number, message: string) => json({ error: message }, status);

class TooLarge extends Error {}

/** Reads a stream into bytes, giving up past `limit`. */
async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** The request body as text: gunzipped when it is gzip (by its magic bytes, in case an edge
 *  already decoded it), with caps on both sizes so a small bomb can't blow up. */
async function body(request: Request): Promise<string> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > LIMITS.compressedBytes) throw new TooLarge();
  if (!request.body) return "";
  const raw = await readAll(request.body, LIMITS.compressedBytes);
  let bytes = raw;
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    const inflated = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = await readAll(inflated, LIMITS.bodyBytes);
  } else if (raw.length > LIMITS.bodyBytes) {
    throw new TooLarge();
  }
  return new TextDecoder().decode(bytes);
}

// A report already stored keeps its row; the only thing a resend may change is the rating, which the
// player can give (or change) after the report first went out. A resend without one never clears it.
const INSERT = `INSERT INTO reports
  (id, schema, app_version, platform, day, kind, puzzle, start, difficulty, hardest, drill_technique,
   solver_level, seconds, mistakes, hints_used, move_count, moves, rating, channel, guided, auto_filled)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (id) DO UPDATE SET rating = excluded.rating
  WHERE excluded.rating IS NOT NULL AND excluded.rating IS NOT reports.rating`;

type Rejection = ReturnType<typeof rejectionInfo> & { error: string };

const REJECT = `INSERT INTO rejections (key, report_id, error, schema, app_version, platform, channel, day, sample)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET count = count + 1`;
const REJECT_AGAIN = `UPDATE rejections SET count = count + 1 WHERE key = ?`;

/** Keeps what was turned away. Counts an error seen before; adds new ones while under the cap. */
async function recordRejections(db: D1Database, list: Rejection[]) {
  if (!list.length) return;
  const { n } = (await db.prepare("SELECT COUNT(*) AS n FROM rejections").first<{ n: number }>())!;
  const full = n + list.length > MAX_REJECTIONS;
  const insert = db.prepare(full ? REJECT_AGAIN : REJECT);
  await db.batch(
    list.map((r) => {
      const key = `${r.report_id ?? "request"}|${r.error}|${r.app_version ?? ""}`;
      return full ? insert.bind(key)
        : insert.bind(key, r.report_id, r.error, r.schema, r.app_version, r.platform, r.channel, r.day, r.sample);
    }),
  );
}

/** A request whose body couldn't be read as reports at all. */
const requestRejection = (error: string, sample = ""): Rejection => ({
  ...rejectionInfo(undefined),
  sample: sample.slice(0, 4000),
  error,
});

async function postReports(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.headers.get(CLIENT_HEADER) !== env.CLIENT_TOKEN) return error(403, "unknown client");
  if (env.LIMITER) {
    // Counted at the edge for a minute and forgotten; the address is never stored.
    const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await env.LIMITER.limit({ key });
    if (!success) return error(429, "slow down");
  }

  // Past the client check, so turned-away requests are worth recording: they came from the app.
  const refuse = async (status: number, message: string, sample?: string) => {
    await recordRejections(env.DB, [requestRejection(message, sample)]);
    return error(status, message);
  };
  let text: string;
  try {
    text = await body(request);
  } catch (e) {
    if (e instanceof TooLarge) return refuse(413, "too large");
    return refuse(400, "bad gzip");
  }
  let reports: unknown;
  try {
    reports = JSON.parse(text);
  } catch {
    return refuse(400, "bad json", text);
  }
  if (!Array.isArray(reports)) return refuse(400, "expected an array of reports", text);
  if (reports.length > LIMITS.batch) return refuse(413, `at most ${LIMITS.batch} reports per request`);

  const rows: Row[] = [];
  const rejected: { id: string | null; error: string }[] = [];
  const kept: Rejection[] = [];
  const seen = new Set<string>();
  for (const r of reports) {
    try {
      const row = toRow(r);
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    } catch (e) {
      if (!(e instanceof Invalid)) throw e;
      rejected.push({ id: reportId(r), error: e.message });
      kept.push({ ...rejectionInfo(r), error: e.message });
    }
  }

  const stored: string[] = [];
  // Already stored; `rated` are those whose rating this request set or changed.
  const duplicate: string[] = [];
  const rated: string[] = [];
  if (rows.length) {
    // An insert and an upsert's update both count one change, so tell them apart by whether the row
    // was there before.
    const existing = await env.DB.prepare(`SELECT id FROM reports WHERE id IN (${rows.map(() => "?").join(", ")})`)
      .bind(...rows.map((r) => r.id)).all<{ id: string }>();
    const before = new Set(existing.results.map((r) => r.id));
    const statement = env.DB.prepare(INSERT);
    const results = await env.DB.batch(
      rows.map((r) =>
        statement.bind(r.id, r.schema, r.app_version, r.platform, r.day, r.kind, r.puzzle, r.start, r.difficulty,
                       r.hardest, r.drill_technique, r.solver_level, r.seconds, r.mistakes, r.hints_used,
                       r.move_count, r.moves, r.rating, r.channel, r.guided, r.auto_filled),
      ),
    );
    results.forEach((res, i) => {
      const id = rows[i].id;
      if (!before.has(id)) stored.push(id);
      else {
        duplicate.push(id);
        if (res.meta.changes > 0) rated.push(id);
      }
    });
  }
  await recordRejections(env.DB, kept);
  // `accepted` is everything the app may drop from its queue: stored now or before.
  return json({ accepted: [...stored, ...duplicate], stored, duplicate, rated, rejected });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/health") {
      if (request.method !== "GET" && request.method !== "HEAD") return error(405, "method not allowed");
      return json({ ok: true });
    }
    if (pathname === "/privacy" || pathname === "/privacy/") {
      if (request.method !== "GET" && request.method !== "HEAD") return error(405, "method not allowed");
      return Response.redirect(PRIVACY_POLICY_URL, 302);
    }
    if (pathname === "/v1/reports") {
      if (request.method !== "POST") return error(405, "method not allowed");
      return postReports(request, env, ctx);
    }
    if (pathname === "/.well-known/apple-app-site-association" || pathname === "/apple-app-site-association") {
      return appSiteAssociation();
    }
    const gift = /^\/gift\/([^/]+)\/?$/.exec(pathname);
    if (gift) {
      if (request.method !== "GET" && request.method !== "HEAD") return error(405, "method not allowed");
      return giftPage(env, gift[1]);
    }
    if (pathname.startsWith("/v1/gifts/")) return handleGift(request, env, pathname);
    if (pathname.startsWith("/v1/admin/")) return handleAdmin(request, env, pathname);
    return error(404, "not found");
  },
} satisfies ExportedHandler<Env>;

// The read side, for the developer: summary stats, stored reports and rejections, behind
// `Authorization: Bearer <ADMIN_TOKEN>` (a Worker secret; never in the app's release builds). Without
// the secret set, every admin path answers 404 as if it didn't exist.

import { adminGift, adminGifts, type GiftEnv } from "./gifts";
import { CHANNELS } from "./validate";

export interface AdminEnv extends GiftEnv {
  ADMIN_TOKEN?: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const error = (status: number, message: string) => json({ error: message }, status);

const sha256 = async (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));

/** Whether the request carries the admin token. Compares hashes in constant time, so neither the
 *  token's length nor its prefix leaks through timing. */
async function authorized(request: Request, token: string): Promise<boolean> {
  const header = request.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(token)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** A `channel` filter: one of CHANNELS, or "none" for reports that didn't say (schema 2 and 3). */
function channelFilter(params: URLSearchParams): { sql: string; binds: string[] } | Response {
  const c = params.get("channel");
  if (c === null || c === "" || c === "all") return { sql: "", binds: [] };
  if (c === "none") return { sql: "channel IS NULL", binds: [] };
  if (!CHANNELS.includes(c)) return error(400, "bad channel");
  return { sql: "channel = ?", binds: [c] };
}

/** `?unguided=1` leaves out guided games (schema 5), whose every move is an answer-level hint. */
const unguided = (params: URLSearchParams) => (params.get("unguided") === "1" ? "guided IS NOT 1" : "");

const where = (...clauses: string[]) => {
  const c = clauses.filter(Boolean);
  return c.length ? `WHERE ${c.join(" AND ")}` : "";
};

async function stats(env: AdminEnv, params: URLSearchParams): Promise<Response> {
  const f = channelFilter(params);
  if (f instanceof Response) return f;
  const u = unguided(params);
  const w = where(f.sql, u);
  const q = (sql: string, binds = f.binds) => env.DB.prepare(sql).bind(...binds);
  const [totals, ratings, channels, versions, platforms, kinds, difficulties, days, hardest, rejections] =
    await env.DB.batch([
      q(`SELECT COUNT(*) AS total, COUNT(rating) AS rated, AVG(rating) AS avgRating, AVG(seconds) AS avgSeconds,
                MIN(day) AS firstDay, MAX(day) AS lastDay, COALESCE(SUM(guided = 1), 0) AS guided,
                COALESCE(SUM(auto_filled > 0), 0) AS autoFilledGames FROM reports ${w}`),
      q(`SELECT rating, COUNT(*) AS count FROM reports ${where(f.sql, u, "rating IS NOT NULL")} GROUP BY rating ORDER BY rating`),
      // Every channel, whatever the filter: it's what the filter picks from.
      q(`SELECT channel, COUNT(*) AS count FROM reports GROUP BY channel ORDER BY count DESC`, []),
      q(`SELECT app_version AS appVersion, COUNT(*) AS count FROM reports ${w} GROUP BY app_version ORDER BY count DESC LIMIT 20`),
      q(`SELECT platform, COUNT(*) AS count FROM reports ${w} GROUP BY platform ORDER BY count DESC`),
      q(`SELECT kind, COUNT(*) AS count FROM reports ${w} GROUP BY kind ORDER BY count DESC`),
      q(`SELECT difficulty, COUNT(*) AS count, AVG(seconds) AS avgSeconds, AVG(mistakes) AS avgMistakes,
                AVG(hints_used) AS avgHints, AVG(rating) AS avgRating, COUNT(rating) AS rated
         FROM reports ${w} GROUP BY difficulty ORDER BY difficulty`),
      q(`SELECT day, COUNT(*) AS count FROM reports ${w} GROUP BY day ORDER BY day DESC LIMIT 30`),
      q(`SELECT hardest AS technique, COUNT(*) AS count FROM reports ${w} GROUP BY hardest ORDER BY count DESC LIMIT 20`),
      q(`SELECT COALESCE(SUM(count), 0) AS total, COUNT(*) AS distinct_ FROM rejections`, []),
    ]);
  const rej = rejections.results[0] as { total: number; distinct_: number };
  return json({
    ...(totals.results[0] as object),
    ratings: ratings.results,
    channels: channels.results,
    versions: versions.results,
    platforms: platforms.results,
    kinds: kinds.results,
    difficulties: difficulties.results,
    days: days.results,
    hardest: hardest.results,
    rejections: { total: rej.total, distinct: rej.distinct_ },
  });
}

interface ReportRow {
  id: string;
  schema: number;
  app_version: string;
  platform: string;
  day: string;
  kind: string;
  puzzle: string;
  start: string | null;
  difficulty: number;
  hardest: string;
  drill_technique: string | null;
  solver_level: string | null;
  seconds: number;
  mistakes: number;
  hints_used: number;
  moves: string;
  rating: number | null;
  channel: string | null;
  guided: number | null;
  auto_filled: number | null;
}

/** A stored row as the app's `SolveReport` (its field names and shape), so the app's `Codable`
 *  types and `sudokugen` read it as is. Optional fields are left out when empty. */
export function toReport(r: ReportRow) {
  const report: Record<string, unknown> = {
    schema: r.schema,
    id: r.id.toUpperCase(),
    appVersion: r.app_version,
    platform: r.platform,
    day: r.day,
    kind: r.kind,
    puzzle: r.puzzle,
    difficulty: r.difficulty,
    hardest: r.hardest,
    seconds: r.seconds,
    mistakes: r.mistakes,
    hintsUsed: r.hints_used,
    moves: JSON.parse(r.moves),
  };
  if (r.start !== null) report.start = r.start;
  if (r.drill_technique !== null) report.drillTechnique = r.drill_technique;
  if (r.solver_level !== null) report.solverLevel = r.solver_level;
  if (r.rating !== null) report.rating = r.rating;
  if (r.channel !== null) report.channel = r.channel;
  if (r.guided !== null && r.guided !== undefined) report.guided = r.guided === 1;
  if (r.auto_filled !== null && r.auto_filled !== undefined) report.autoFilled = r.auto_filled;
  return report;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f-]{0,36}$/i;

function limit(params: URLSearchParams, fallback: number, max: number): number | Response {
  const raw = params.get("limit");
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) return error(400, `limit is 1 to ${max}`);
  return n;
}

/** `?order=recent` gives the latest reports by day (for a glance); otherwise pages through every
 *  report by id with `after` (for exports), and `next` is the `after` for the next page. */
async function reports(env: AdminEnv, params: URLSearchParams): Promise<Response> {
  const f = channelFilter(params);
  if (f instanceof Response) return f;
  const since = params.get("since");
  if (since !== null && !DAY.test(since)) return error(400, "since takes a day, YYYY-MM-DD");
  const clauses = [f.sql, unguided(params)];
  const binds: (string | number)[] = [...f.binds];
  if (since !== null) {
    clauses.push("day >= ?");
    binds.push(since);
  }
  if (params.get("order") === "recent") {
    const n = limit(params, 50, 500);
    if (n instanceof Response) return n;
    const rows = await env.DB.prepare(`SELECT * FROM reports ${where(...clauses)} ORDER BY day DESC, id LIMIT ?`)
      .bind(...binds, n).all<ReportRow>();
    return json({ reports: rows.results.map(toReport), next: null });
  }
  const after = (params.get("after") ?? "").toLowerCase();
  if (!ID.test(after)) return error(400, "bad after");
  const n = limit(params, 500, 2000);
  if (n instanceof Response) return n;
  clauses.push("id > ?");
  binds.push(after);
  const rows = await env.DB.prepare(`SELECT * FROM reports ${where(...clauses)} ORDER BY id LIMIT ?`)
    .bind(...binds, n).all<ReportRow>();
  const page = rows.results;
  return json({ reports: page.map(toReport), next: page.length === n ? page[page.length - 1].id : null });
}

async function rejections(env: AdminEnv, params: URLSearchParams): Promise<Response> {
  const n = limit(params, 100, 1000);
  if (n instanceof Response) return n;
  const rows = await env.DB.prepare(
    `SELECT report_id AS reportId, error, schema, app_version AS appVersion, platform, channel, day, count, sample
     FROM rejections ORDER BY day IS NULL, day DESC, count DESC LIMIT ?`,
  ).bind(n).all();
  return json({ rejections: rows.results });
}

export async function handleAdmin(request: Request, env: AdminEnv, pathname: string): Promise<Response> {
  if (!env.ADMIN_TOKEN) return error(404, "not found");
  if (!(await authorized(request, env.ADMIN_TOKEN))) return error(401, "unauthorized");
  const url = new URL(request.url);
  const params = url.searchParams;
  if (pathname === "/v1/admin/gifts") return adminGifts(request, env, url.origin);
  const gift = /^\/v1\/admin\/gifts\/([^/]+)$/.exec(pathname);
  if (gift) return adminGift(request, env, gift[1]);
  const read = request.method === "GET" || request.method === "HEAD";
  switch (pathname) {
    case "/v1/admin/stats":
      return read ? stats(env, params) : error(405, "method not allowed");
    case "/v1/admin/reports":
      return read ? reports(env, params) : error(405, "method not allowed");
    case "/v1/admin/rejections":
      if (read) return rejections(env, params);
      if (request.method === "DELETE") {
        const res = await env.DB.prepare("DELETE FROM rejections").run();
        return json({ deleted: res.meta.changes });
      }
      return error(405, "method not allowed");
    default:
      return error(404, "not found");
  }
}

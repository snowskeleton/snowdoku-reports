// Checks one SolveReport (schema 2 to 6, from the Snowdoku app's App/Statistics/SolveReport.swift) and
// turns it into a database row. Unknown fields are dropped, never stored.

export const LIMITS = {
  /** Reports per request. */
  batch: 100,
  /** Request body as sent (gzipped). */
  compressedBytes: 256 * 1024,
  /** Request body after gunzip. */
  bodyBytes: 2 * 1024 * 1024,
  /** Moves per report: a game places at most 81 digits. */
  moves: 100,
  appVersion: 32,
  identifier: 48,
};

export const SCHEMAS = [2, 3, 4, 5, 6];
/** Which build sent a report (schema 4). */
export const CHANNELS = ["debug", "testflight", "app_store", "unknown"];
const KINDS = ["random", "daily", "practice", "drill"];
const PLATFORMS = ["iOS", "macOS"];
// The app's Level raw values: a tier and a step, or "impossible". Tiers gain steps as the engine grows
// (beginner3 came with pair singles), so any single-digit step is accepted.
const LEVEL = /^(?:(?:beginner|easy|medium|hard|expert|master)[1-9]|impossible)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 81 cells, 0 or "." for an empty one. The app's `Grid.string` writes ".", so every report up to app
// 0.1 used dots; they're stored as 0s, the one format exports have.
const GRID = /^[0-9.]{81}$/;
const grid = (s: string) => s.replaceAll(".", "0");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Technique raw values are camelCase identifiers; the list grows with the engine, so only the shape is checked.
const TECHNIQUE = new RegExp(`^[A-Za-z][A-Za-z0-9]{0,${LIMITS.identifier - 1}}$`);
const VERSION = new RegExp(`^[0-9A-Za-z.+-]{1,${LIMITS.appVersion}}$`);
const MAX_SECONDS = 7 * 24 * 3600;
const MAX_COUNT = 100_000;

export interface Move {
  technique: string;
  seconds: number;
  at: number;
  mistakes: number;
  /** Schema 6: the cell filled, 0 to 80 in reading order; missing when the app doesn't know it. */
  cell?: number;
  hintLevel?: number;
  applied: boolean;
}

export interface Row {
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
  move_count: number;
  moves: string;
  rating: number | null;
  channel: string | null;
  /** Schema 5: the game was played in guided mode (1) or not (0); NULL when not sent. */
  guided: number | null;
  /** Schema 5: cells Finish filled, which have no moves. */
  auto_filled: number | null;
}

export class Invalid extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function str(o: Record<string, unknown>, key: string, pattern: RegExp): string {
  const v = o[key];
  if (typeof v !== "string" || !pattern.test(v)) throw new Invalid(`bad ${key}`);
  return v;
}

function optStr(o: Record<string, unknown>, key: string, pattern: RegExp): string | null {
  return o[key] === undefined || o[key] === null ? null : str(o, key, pattern);
}

function oneOf(o: Record<string, unknown>, key: string, values: string[]): string {
  const v = o[key];
  if (typeof v !== "string" || !values.includes(v)) throw new Invalid(`bad ${key}`);
  return v;
}

function num(o: Record<string, unknown>, key: string, max: number): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max) throw new Invalid(`bad ${key}`);
  return v;
}

function int(o: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Invalid(`bad ${key}`);
  return v;
}

function move(v: unknown, schema: number): Move {
  if (!isObject(v)) throw new Invalid("bad move");
  const m: Move = {
    technique: str(v, "technique", TECHNIQUE),
    seconds: num(v, "seconds", MAX_SECONDS),
    at: num(v, "at", MAX_SECONDS),
    mistakes: int(v, "mistakes", 0, MAX_COUNT),
    applied: (() => {
      if (typeof v.applied !== "boolean") throw new Invalid("bad applied");
      return v.applied;
    })(),
  };
  if (v.hintLevel !== undefined && v.hintLevel !== null) m.hintLevel = int(v, "hintLevel", 0, 100);
  if (schema >= 6 && v.cell !== undefined && v.cell !== null) m.cell = int(v, "cell", 0, 80);
  return m;
}

/** Schema 3's optional 1–5 star rating. Anything else (a fraction, 0, 6, a string) is dropped
 *  rather than rejecting the whole report: the solve is worth keeping without it. */
function rating(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5 ? v : null;
}

/** The report's id, if it has a usable one, so a rejection can name it. */
export function reportId(v: unknown): string | null {
  return isObject(v) && typeof v.id === "string" && UUID.test(v.id) ? v.id : null;
}

/** How much of a rejected report `rejections.sample` keeps. */
export const SAMPLE_CHARS = 4000;

/** What a rejection records about the report: its fields that are well formed (others are null, so
 *  nothing odd gets stored in their columns) and the start of the report as sent. */
export function rejectionInfo(v: unknown) {
  const o = isObject(v) ? v : {};
  const valid = (key: string, test: (x: unknown) => boolean) => (test(o[key]) ? o[key] : null);
  const id = reportId(v);
  let sample: string;
  try {
    sample = JSON.stringify(v) ?? String(v);
  } catch {
    sample = String(v);
  }
  return {
    report_id: id?.toLowerCase() ?? null,
    schema: valid("schema", (x) => typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 1000) as number | null,
    app_version: valid("appVersion", (x) => typeof x === "string" && VERSION.test(x)) as string | null,
    platform: valid("platform", (x) => typeof x === "string" && PLATFORMS.includes(x)) as string | null,
    channel: valid("channel", (x) => typeof x === "string" && CHANNELS.includes(x)) as string | null,
    day: valid("day", (x) => typeof x === "string" && DAY.test(x)) as string | null,
    sample: sample.slice(0, SAMPLE_CHARS),
  };
}

export function toRow(v: unknown): Row {
  if (!isObject(v)) throw new Invalid("not an object");
  const schema = v.schema;
  if (typeof schema !== "number" || !SCHEMAS.includes(schema)) throw new Invalid("unsupported schema");
  const id = str(v, "id", UUID).toLowerCase();
  if (!Array.isArray(v.moves)) throw new Invalid("bad moves");
  if (v.moves.length > LIMITS.moves) throw new Invalid("too many moves");
  const moves = v.moves.map((m) => move(m, schema));
  return {
    id,
    schema,
    app_version: str(v, "appVersion", VERSION),
    platform: oneOf(v, "platform", PLATFORMS),
    day: str(v, "day", DAY),
    kind: oneOf(v, "kind", KINDS),
    puzzle: grid(str(v, "puzzle", GRID)),
    start: (() => { const s = optStr(v, "start", GRID); return s === null ? null : grid(s); })(),
    difficulty: int(v, "difficulty", 1, 7),
    hardest: str(v, "hardest", TECHNIQUE),
    drill_technique: optStr(v, "drillTechnique", TECHNIQUE),
    solver_level: optStr(v, "solverLevel", LEVEL),
    seconds: num(v, "seconds", MAX_SECONDS),
    mistakes: int(v, "mistakes", 0, MAX_COUNT),
    hints_used: int(v, "hintsUsed", 0, MAX_COUNT),
    move_count: moves.length,
    moves: JSON.stringify(moves),
    rating: schema >= 3 ? rating(v.rating) : null,
    // Schema 4 says which build sent it; it may be missing, but a value must be a known one.
    channel: schema >= 4 && v.channel !== undefined && v.channel !== null ? oneOf(v, "channel", CHANNELS) : null,
    // Schema 5: guided mode (every move is an answer-level hint there) and how many cells Finish filled.
    guided: schema >= 5 && v.guided !== undefined && v.guided !== null ? (() => {
      if (typeof v.guided !== "boolean") throw new Invalid("bad guided");
      return v.guided ? 1 : 0;
    })() : null,
    auto_filled: schema >= 5 && v.autoFilled !== undefined && v.autoFilled !== null ? int(v, "autoFilled", 0, 81) : null,
  };
}

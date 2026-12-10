// Brings the database up to date with the migrations bundled into this Worker (src/migrations.ts),
// so code never runs against a schema it doesn't expect, however it was deployed. It keeps the same
// `d1_migrations` table as `wrangler d1 migrations apply`, so the two agree on what has run.

import { MIGRATIONS } from "./migrations";

/** Wrangler's own table, created the way Wrangler creates it. */
const TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

/** A migration file's statements: `--` comments dropped, split on semicolons. */
export function statements(sql: string): string[] {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Applies every bundled migration the database hasn't had, in order, each in one transaction
 *  with its `d1_migrations` row. When another isolate applies the same one at the same moment,
 *  ours fails and rolls back; finding it recorded then counts as done. Returns the names applied. */
export async function applyMigrations(db: D1Database): Promise<string[]> {
  await db.prepare(TABLE).run();
  const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const done = new Set(results.map((r) => r.name));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.name)) continue;
    try {
      await db.batch([
        ...statements(m.sql).map((s) => db.prepare(s)),
        db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(m.name),
      ]);
      applied.push(m.name);
    } catch (e) {
      const recorded = await db.prepare("SELECT 1 FROM d1_migrations WHERE name = ?").bind(m.name).first();
      if (!recorded) throw e;
    }
  }
  if (applied.length) console.log(`applied migrations: ${applied.join(", ")}`);
  return applied;
}

let ready: Promise<unknown> | null = null;

/** Once per isolate: a cold start checks the schema, every later request reuses the result. A
 *  failure isn't kept, so the next request tries again. */
export function migrate(db: D1Database): Promise<unknown> {
  ready ??= applyMigrations(db).catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

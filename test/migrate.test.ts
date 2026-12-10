import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CLIENT_HEADER } from "../src/index";
import { applyMigrations, statements } from "../src/migrate";
import { MIGRATIONS } from "../src/migrations";

const names = MIGRATIONS.map((m) => m.name);

async function columns(): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info('reports')").all<{ name: string }>();
  return results.map((r) => r.name);
}

async function recorded(): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{ name: string }>();
  return results.map((r) => r.name);
}

async function dropEverything() {
  await env.DB.batch([env.DB.prepare("DROP TABLE IF EXISTS reports"), env.DB.prepare("DROP TABLE IF EXISTS d1_migrations")]);
}

describe("migrations", () => {
  it("bundles every file in migrations/, split as Wrangler splits them", () => {
    // Regenerate with `node scripts/sync-migrations.mjs` (Wrangler also runs it on every build).
    expect(names).toEqual(env.TEST_MIGRATIONS.map((m) => m.name));
    for (const m of MIGRATIONS) {
      const theirs = env.TEST_MIGRATIONS.find((t) => t.name === m.name)!;
      expect(statements(m.sql)).toEqual(statements(theirs.queries.join(";\n")));
    }
  });

  it("builds a fresh database, then has nothing left to do", async () => {
    await dropEverything();
    expect(await applyMigrations(env.DB)).toEqual(names);
    expect(await columns()).toContain("rating");
    expect(await recorded()).toEqual(names);
    expect(await applyMigrations(env.DB)).toEqual([]);
  });

  it("finishes a database a deploy left behind, and the Worker stores ratings again", async () => {
    // Production on 2026-12-10: 0001 applied by Wrangler, the code for 0002 deployed without it.
    await env.DB.batch([
      env.DB.prepare("DROP INDEX IF EXISTS reports_rating"),
      env.DB.prepare("ALTER TABLE reports DROP COLUMN rating"),
      env.DB.prepare("DELETE FROM d1_migrations WHERE name = '0002_rating.sql'"),
    ]);
    expect(await columns()).not.toContain("rating");
    expect(await applyMigrations(env.DB)).toEqual(["0002_rating.sql"]);
    expect(await columns()).toContain("rating");
    expect(await recorded()).toEqual(names);
  });

  it("lets two isolates migrate at once", async () => {
    await dropEverything();
    const [a, b] = await Promise.all([applyMigrations(env.DB), applyMigrations(env.DB)]);
    expect([...a, ...b].sort()).toEqual([...names].sort());
    expect(await recorded()).toEqual(names);
  });

  it("migrates before storing a report", async () => {
    await dropEverything();
    const res = await exports.default.fetch("https://reports.test/v1/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json", [CLIENT_HEADER]: env.CLIENT_TOKEN },
      body: JSON.stringify([]),
    });
    expect(res.status).toBeLessThan(500);
    expect(await recorded()).toEqual(names);
  });
});

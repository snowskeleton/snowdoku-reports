#!/usr/bin/env node
// Dumps every stored report from D1 as JSON lines, one SolveReport (the app's own field names and
// shape) per line, for local analysis with sudokugen. Pages through the table by id.
//
//   node scripts/export.mjs [--local] [--since YYYY-MM-DD] > reports.jsonl

import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const remote = !args.includes("--local");
const sinceAt = args.indexOf("--since");
const since = sinceAt >= 0 ? args[sinceAt + 1] : null;
if (since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(since ?? "")) {
  console.error("--since takes a day, YYYY-MM-DD");
  process.exit(2);
}
const PAGE = 2000;

function query(sql) {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", "snowdoku-reports", remote ? "--remote" : "--local", "--json", "--command", sql],
    { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
  );
  return JSON.parse(out)[0].results;
}

const toReport = (r) => {
  const report = {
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
  return report;
};

let after = "";
let total = 0;
for (;;) {
  // Values are checked above or are ids we wrote, so inlining them is safe.
  const where = [`id > '${after.replace(/'/g, "")}'`];
  if (since) where.push(`day >= '${since}'`);
  const rows = query(`SELECT * FROM reports WHERE ${where.join(" AND ")} ORDER BY id LIMIT ${PAGE}`);
  for (const r of rows) process.stdout.write(JSON.stringify(toReport(r)) + "\n");
  total += rows.length;
  if (rows.length < PAGE) break;
  after = rows[rows.length - 1].id;
}
console.error(`exported ${total} reports`);

#!/usr/bin/env node
// Dumps every stored report as JSON lines, one SolveReport (the app's own field names and shape,
// rating and channel included) per line, for local analysis with sudokugen. Pages through the
// admin API by id; see admin.mjs for the token and --local / --url.
//
//   node scripts/export.mjs [--since YYYY-MM-DD] [--channel debug|testflight|app_store|unknown|none] > reports.jsonl

import { client, option } from "./admin.mjs";

const args = process.argv.slice(2);
const since = option(args, "--since");
if (since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
  console.error("--since takes a day, YYYY-MM-DD");
  process.exit(2);
}
const channel = option(args, "--channel");
const api = client(args);

let after = "";
let total = 0;
for (;;) {
  const page = await api.get("/reports", { after, since, channel, limit: 2000 });
  for (const r of page.reports) process.stdout.write(JSON.stringify(r) + "\n");
  total += page.reports.length;
  if (!page.next) break;
  after = page.next;
}
console.error(`exported ${total} reports`);

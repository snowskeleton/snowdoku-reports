#!/usr/bin/env node
// How collection is going: totals, channels, versions, kinds, difficulties, recent days, ratings
// and rejections, from the admin API (see admin.mjs for the token and --local / --url).
//
//   node scripts/stats.mjs [--channel debug|testflight|app_store|unknown|none] [--unguided] [--json]

import { client, option } from "./admin.mjs";

const args = process.argv.slice(2);
const s = await client(args).get("/stats", {
  channel: option(args, "--channel"),
  unguided: args.includes("--unguided") ? 1 : null,
});
if (args.includes("--json")) {
  console.log(JSON.stringify(s, null, 2));
  process.exit(0);
}

const DIFFICULTY = ["", "Beginner", "Easy", "Medium", "Hard", "Expert", "Master", "Impossible"];
const n = (x, digits = 1) => (x === null || x === undefined ? "–" : Number(x).toFixed(digits));
const time = (sec) => (sec === null || sec === undefined ? "–" : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`);
const list = (title, rows, label) => {
  if (!rows.length) return;
  console.log(`\n${title}`);
  for (const r of rows) console.log(`  ${String(label(r)).padEnd(24)} ${r.count}`);
};

console.log(`Reports: ${s.total}${s.total ? ` (${s.firstDay} to ${s.lastDay})` : ""}`);
console.log(`Rated:   ${s.rated}${s.rated ? `, average ${n(s.avgRating, 2)}` : ""}`);
console.log(`Guided:  ${s.guided ?? 0}`);
console.log(`Finish:  ${s.autoFilledGames ?? 0} games`);
console.log(`Rejections: ${s.rejections.total} (${s.rejections.distinct} distinct)`);
list("Channels (all reports)", s.channels, (r) => r.channel ?? "(not sent)");
list("App versions", s.versions, (r) => r.appVersion);
list("Platforms", s.platforms, (r) => r.platform);
list("Kinds", s.kinds, (r) => r.kind);
if (s.difficulties.length) {
  console.log("\nDifficulty                 count  avg time  mistakes  hints  rating");
  for (const d of s.difficulties)
    console.log(`  ${(DIFFICULTY[d.difficulty] ?? d.difficulty).padEnd(24)} ${String(d.count).padStart(5)}  ${time(d.avgSeconds).padStart(8)}  ${n(d.avgMistakes).padStart(8)}  ${n(d.avgHints).padStart(5)}  ${n(d.avgRating, 2).padStart(6)}`);
}
list("Ratings", s.ratings, (r) => "★".repeat(r.rating));
list("Hardest technique (top 20)", s.hardest, (r) => r.technique);
list("Latest days", s.days, (r) => r.day);

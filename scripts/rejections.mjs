#!/usr/bin/env node
// Reports the server turned away, newest day first (see admin.mjs for the token and --local / --url).
//
//   node scripts/rejections.mjs [--limit N] [--samples] [--clear]

import { client, option } from "./admin.mjs";

const args = process.argv.slice(2);
const api = client(args);
if (args.includes("--clear")) {
  const { deleted } = await api.del("/rejections");
  console.log(`cleared ${deleted} rejections`);
  process.exit(0);
}
const { rejections } = await api.get("/rejections", { limit: option(args, "--limit") ?? 100 });
if (!rejections.length) console.log("No rejections.");
for (const r of rejections) {
  const where = [r.appVersion, r.platform, r.channel, r.schema && `schema ${r.schema}`].filter(Boolean).join(", ");
  console.log(`${r.day ?? "no day    "}  ×${r.count}  ${r.error}${where ? `  (${where})` : ""}${r.reportId ? `  ${r.reportId}` : ""}`);
  if (args.includes("--samples") && r.sample) console.log(`    ${r.sample}`);
}

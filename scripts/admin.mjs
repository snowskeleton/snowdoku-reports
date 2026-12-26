// Shared by the scripts that read the server through its admin API (export, stats, rejections).
// The token is the Worker's ADMIN_TOKEN secret: $SNOWDOKU_ADMIN_TOKEN, or Bitwarden Secrets Manager
// (SNOWDOKU_REPORT_ADMIN_TOKEN, through ~/.local/bin/bws-get). No Cloudflare login needed.
//
//   --local        the `wrangler dev` server (http://localhost:8787, token from .dev.vars)
//   --url <base>   any other server, e.g. a branch preview

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BWS_GET = join(homedir(), ".local", "bin", "bws-get");
const SECRET = "SNOWDOKU_REPORT_ADMIN_TOKEN";

export function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] ?? null : null;
}

function token(local) {
  if (process.env.SNOWDOKU_ADMIN_TOKEN) return process.env.SNOWDOKU_ADMIN_TOKEN.trim();
  if (local) {
    const vars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
    const m = vars.match(/^ADMIN_TOKEN\s*=\s*"?([^"\n]+)"?/m);
    if (m) return m[1];
  }
  try {
    return execFileSync(BWS_GET, [SECRET], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
  } catch {
    console.error(`No admin token: set SNOWDOKU_ADMIN_TOKEN, or check that ${BWS_GET} can read ${SECRET}`);
    process.exit(2);
  }
}

/** A client for the admin API: `get("/stats", { channel: "debug" })`. */
export function client(args = process.argv.slice(2)) {
  const local = args.includes("--local");
  const base = option(args, "--url") ?? (local ? "http://localhost:8787" : "https://reports.lyonslabs.net");
  const auth = { Authorization: `Bearer ${token(local)}` };
  async function call(method, path, params = {}) {
    const url = new URL(`/v1/admin${path}`, base);
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) url.searchParams.set(k, String(v));
    const res = await fetch(url, { method, headers: auth });
    if (!res.ok) {
      console.error(`${method} ${url}: HTTP ${res.status} ${await res.text()}`);
      process.exit(1);
    }
    return res.json();
  }
  return { get: (path, params) => call("GET", path, params), del: (path) => call("DELETE", path) };
}

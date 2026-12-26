# Snowdoku report server: working in this repo

A Cloudflare Worker (`src/index.ts`) that stores the Snowdoku app's solve reports in D1. The README has the full API, what's stored, and how deploys work. Read it first.

## Checking on the data

When the user asks how collection is going, use the admin API through the scripts. They need no Cloudflare login, just the token, which they read from Bitwarden Secrets Manager:

```sh
npm run stats                        # totals, channels, versions, difficulties, ratings, latest days, rejection count
npm run stats -- --channel app_store # real players only (debug = the developer's own Debug builds)
npm run rejections -- --samples      # what was turned away, and why
./scripts/export.sh                  # every report as JSON lines, for deeper analysis
```

- Channels: `debug` (the developer's Xcode builds), `testflight`, `app_store`, `unknown`, and NULL for reports from before schema 4. When the user asks about real players, filter out `debug`.
- The table has no receive time (by design, for privacy). An empty or quiet table can mean no players, or uploads failing: check `npm run rejections`, and whether a release with the uploader is out.
- Use `--clear` on rejections only when the user asks.

## Rules

- Production (`snowdoku-reports`) is read-only for you. Never write to it or run `wrangler d1 execute` that changes it. Schema changes go through `migrations/` and a deploy.
- Push to `main` deploys to production through Workers Builds (tests, migrations, deploy). Run `npm test` and `npm run typecheck` before pushing.
- Privacy: no IP addresses, headers, user agents, receive times, or install/device identifiers, ever. Ask the user before adding any field to what's stored. Keep `src/index.ts` exporting only the handler (constants live in `src/constants.ts`); workerd refuses other exports.
- The `ADMIN_TOKEN` secret and `SNOWDOKU_REPORT_ADMIN_TOKEN` in Bitwarden must match. If you rotate it, update both (`wrangler secret put ADMIN_TOKEN`, then Bitwarden), and give the app the new one: `Scripts/report-admin-key.sh` in the app's repo, then one launch of a Debug build.

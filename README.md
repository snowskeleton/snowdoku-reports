# Snowdoku report server

A Cloudflare Worker that collects Snowdoku's solve reports into a D1 database. Each finished game in the app builds a `SolveReport`: the puzzle, the technique each move needed and how long it took, mistakes, hints, and the player's on-device solver level. The app uploads them in gzipped batches. The Worker checks and stores them, and that's all it does. Grading technique difficulty from everyone's solves happens offline, on exports, with the app repo's `sudokugen`.

- Endpoint: `https://reports.lyonslabs.net` (also `https://snowdoku-reports.isaac-6bd.workers.dev`)
- D1 database: `snowdoku-reports` (`0e619ec5-0106-460b-b8af-71e81c5caf6c`), table `reports`; previews use `snowdoku-reports-preview`

## What it stores

One row per report, keyed by the game's UUID, so a report sent twice is stored once. The columns are the report's own fields: schema, app version, platform (iOS or macOS), the UTC day it was finished (no time of day), kind (random, daily, practice, drill), the puzzle, a drill's starting position, difficulty, hardest technique, drill technique, solver level, seconds, mistakes, hints used, the moves as a JSON array (`technique`, `seconds`, `at`, `mistakes`, `hintLevel`, `applied`), and the player's optional 1–5 star rating (schema 3; NULL when none). See `migrations/`.

The player can rate a puzzle after its report went out, so the app sends the report again with the rating. A resend of a stored report changes only its rating: it sets or changes it, and a resend without one leaves it. A rating that isn't a whole number from 1 to 5 is dropped (stored as NULL); the report itself is still kept.

It does **not** store IP addresses, request headers, user agents or the time a report arrived. Reports carry no install or device identifier. Fields the Worker doesn't know about are dropped before storing. Request logs (Logpush) are off. The rate limiter counts requests per connecting address at Cloudflare's edge over one minute; the Worker never stores or logs that address.

Players turn uploads off with the same switch as usage metrics (Settings → Analytics in the app).

## API

`POST /v1/reports`

- Headers: `Content-Encoding: gzip`, `X-Snowdoku-Client: snowdoku-app-v1`. The header value ships in the app, so it isn't a secret. It just keeps casual scanners out. Without it the Worker answers 403.
- Body: a JSON array of `SolveReport`s (schema 2 or 3), gzipped. Plain JSON also works.
- Limits: 100 reports per request, 256 KB as sent, 2 MB unzipped, 100 moves per report, 30 requests a minute per client. Over a limit: 413 or 429.
- Each report is checked on its own. A bad one is rejected and the rest are still stored. Only a body that isn't a JSON array fails the whole request (400).
- Response:

  ```json
  { "accepted": ["…ids stored now or before…"], "stored": [], "duplicate": [], "rated": [], "rejected": [{ "id": "…", "error": "bad puzzle" }] }
  ```

  The app removes `accepted` ids from its queue, and also the ids in `rejected`, since sending a malformed report again won't fix it. Ids come back lowercased. `rated` lists the duplicates whose rating this request set or changed.

`GET /v1/health` returns `{"ok":true}`.

`GET /privacy` is the app's privacy policy as a web page, the App Store's privacy policy link. The text is the app's own `App/Resources/PrivacyPolicy.md`, copied into `src/privacy-policy.ts` by `node scripts/sync-privacy.mjs`. Run that whenever the app's policy changes, then commit and deploy.

## Develop

```sh
npm install
npm test            # vitest in the Workers runtime (Miniflare), with the migration applied
npm run typecheck
npx wrangler dev    # local server with a local D1
```

## Deploy

**Migrations run themselves.** Wrangler runs `scripts/sync-migrations.mjs` before every build (the `build` command in `wrangler.jsonc`: deploy, preview and dev), which bundles `migrations/*.sql` into the Worker (`src/migrations.ts`). Before it touches the database, the Worker applies any bundled migration the database hasn't had (`src/migrate.ts`, once per isolate), recording it in `d1_migrations` as `wrangler d1 migrations apply` does. So code and the schema it needs always ship together, whatever runs the deploy: Workers Builds, `wrangler deploy` by hand, or a preview (whose database now migrates too). On 2026-12-10 a Workers Builds deploy ran only `wrangler deploy`, leaving production on new code without its migration; this is why. A migration is applied in one transaction with its `d1_migrations` row, so it must be valid SQLite in a transaction, and its statements are split on semicolons (no semicolons inside strings or triggers). A failed migration answers `503 database not ready`, which the app retries later.

Cloudflare Workers Builds is connected to this repo. Its settings (Worker → Settings → Build) should be:

| Setting | Value |
|---|---|
| Build command | `npm test` |
| Deploy command | `npm run deploy` (applies new migrations to `snowdoku-reports`, then `wrangler deploy`) |
| Non-production branch deploy command | `npx wrangler preview` (or `npm run preview`) |

- **Push to `main`**: tests, then deploys to `reports.lyonslabs.net`.
- **Any other branch or pull request**: tests, then a *Preview* named after the branch (`https://<branch>-snowdoku-reports.isaac-6bd.workers.dev`; Cloudflare comments it on the pull request). Previews use the `previews` block in `wrangler.jsonc`: their own database, `snowdoku-reports-preview`, and their own rate-limit counter, so they never touch real reports or production traffic.

The preview database is shared by every branch and is disposable; previews migrate it themselves, like production. Clear it with `npx wrangler d1 execute snowdoku-reports-preview --remote --command "DELETE FROM reports"`. Delete a branch's preview with `npx wrangler preview delete --name <branch>`.

By hand (signed in with `npx wrangler login`; Wrangler isn't installed globally):

```sh
npm run deploy    # production
npm run preview   # a Preview named after the current branch
```

The custom domain `reports.lyonslabs.net` is set in `wrangler.jsonc`, and `deploy` keeps it attached.

When the report fields change, the app bumps `SolveReport.schema`. Add the new number to `SCHEMAS` in `src/validate.ts`, and a migration if the new fields need columns. Deploy that before shipping the app: reports with a schema the Worker doesn't know come back rejected as `unsupported schema`, and the app drops them.

## Export

```sh
./scripts/export.sh                     # exports/reports-<UTC date>.jsonl
./scripts/export.sh --since 2026-12-01  # only reports finished on or after that day
node scripts/export.mjs > reports.jsonl # to stdout
```

Each line is one `SolveReport` with the app's own field names, so the app's `Codable` types read it as is. The script pages through the table with `wrangler d1 execute --remote --json`. For a raw SQL backup, run `npx wrangler d1 export snowdoku-reports --remote --output backup.sql`.

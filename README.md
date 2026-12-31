# Snowdoku report server

A Cloudflare Worker that collects Snowdoku's solve reports into a D1 database. Each finished game in the app builds a `SolveReport`: the puzzle, the technique each move needed and how long it took, mistakes, hints, and the player's on-device solver level. The app uploads them in gzipped batches. The Worker checks and stores them, keeps the ones it turns away, and serves both to the developer through a token-protected admin API (stats, reports, rejections). Grading technique difficulty from everyone's solves happens offline, on exports, with the app repo's `sudokugen`.

- Endpoint: `https://reports.lyonslabs.net` (also `https://snowdoku-reports.isaac-6bd.workers.dev`)
- D1 database: `snowdoku-reports` (`0e619ec5-0106-460b-b8af-71e81c5caf6c`), table `reports`; previews use `snowdoku-reports-preview`

## What it stores

One row per report, keyed by the game's UUID, so a report sent twice is stored once. The columns are the report's own fields: schema, app version, platform (iOS or macOS), the UTC day it was finished (no time of day), kind (random, daily, practice, drill), the puzzle, a drill's starting position, difficulty, hardest technique, drill technique, solver level, seconds, mistakes, hints used, the moves as a JSON array (`technique`, `seconds`, `at`, `mistakes`, `hintLevel`, `applied`, and from schema 6 `cell`, the cell filled, 0–80 in reading order of `puzzle`; missing when the app doesn't know it), the player's optional 1–5 star rating (schema 3; NULL when none), the channel: which build sent it, `debug`, `testflight`, `app_store` or `unknown` (schema 4; NULL for older reports), whether the game was played in guided mode (`guided`, stored 1/0; every move of a guided game is an answer-level hint, so leave these out of hint stats), and `autoFilled`, how many cells Finish filled (0–81; those cells have no moves) (both schema 5; NULL for older reports or when not sent). Debug builds upload too, so filter by channel for real players. See `migrations/`.

Reports the Worker turns away go to a `rejections` table: the error, the report's id, schema, app version, platform, channel and day when they're well formed, a count of how often it was sent, and the first 4,000 characters of the report as sent. A request that couldn't be read at all (bad gzip or JSON, too large) is counted the same way, with no report id. Only requests with the app's header are recorded. The table stops taking new rows at 5,000 (rows already there still count up).

The player can rate a puzzle after its report went out, so the app sends the report again with the rating. A resend of a stored report changes only its rating: it sets or changes it, and a resend without one leaves it. A rating that isn't a whole number from 1 to 5 is dropped (stored as NULL); the report itself is still kept.

Neither table stores IP addresses, request headers, user agents or the time a report arrived. Reports carry no install or device identifier. Fields the Worker doesn't know about are dropped before storing. Puzzles and drill starts may use `.` or `0` for an empty cell (the app sends dots); they're stored with `0`s. Request logs (Logpush) are off. The rate limiter counts requests per connecting address at Cloudflare's edge over one minute; the Worker never stores or logs that address.

Players turn uploads off with the same switch as usage metrics (Settings → Analytics in the app).

## API

`POST /v1/reports`

- Headers: `Content-Encoding: gzip`, `X-Snowdoku-Client: snowdoku-app-v1`. The header value ships in the app, so it isn't a secret. It just keeps casual scanners out. Without it the Worker answers 403.
- Body: a JSON array of `SolveReport`s (schema 2 to 6), gzipped. Plain JSON also works.
- Limits: 100 reports per request, 256 KB as sent, 2 MB unzipped, 100 moves per report, 30 requests a minute per client. Over a limit: 413 or 429.
- Each report is checked on its own. A bad one is rejected and the rest are still stored. Only a body that isn't a JSON array fails the whole request (400).
- Response:

  ```json
  { "accepted": ["…ids stored now or before…"], "stored": [], "duplicate": [], "rated": [], "rejected": [{ "id": "…", "error": "bad puzzle" }] }
  ```

  The app removes `accepted` ids from its queue, and also the ids in `rejected`, since sending a malformed report again won't fix it. Ids come back lowercased. `rated` lists the duplicates whose rating this request set or changed.

### Admin API

For the developer, behind `Authorization: Bearer <ADMIN_TOKEN>`. `ADMIN_TOKEN` is a Worker secret (`wrangler secret put ADMIN_TOKEN`); the developer's copy is `SNOWDOKU_REPORT_ADMIN_TOKEN` in Bitwarden Secrets Manager. Without the secret, these paths answer 404. Previews have no secret, so the admin API is off there. A Debug build of the app given the token saves it in the iCloud Keychain; any build that finds it there shows Settings → Report Data (see the app's `App/ReportData/`).

- `GET /v1/admin/stats[?channel=&unguided=1]`: totals (with `guided`, the guided games, and `autoFilledGames`, those where Finish filled cells), first and last day, ratings, and counts by channel, app version, platform, kind, difficulty (with average time, mistakes, hints and rating), hardest technique, and the latest 30 days; plus the rejection count. `channel` is `debug`, `testflight`, `app_store`, `unknown`, or `none` (reports that didn't say); it filters everything but the channel counts. `unguided=1` leaves out guided games (it works on `reports` too).
- `GET /v1/admin/reports[?after=&since=&channel=&unguided=&limit=]`: reports in the app's `SolveReport` shape, by id, `limit` (default 500, at most 2,000) at a time; pass the answer's `next` as `after` for the next page (null at the end). `since` is a day, YYYY-MM-DD. With `order=recent`: the latest `limit` (default 50, at most 500) by day, one page.
- `GET /v1/admin/rejections[?limit=]`: rejections, newest day first. `DELETE` clears them.

### Gift links

Links that unlock the app without ads and without a subscription, for the developer to give away. A gift lasts forever or through a last day (UTC), can cap how many times it's taken, and can be revoked. Stored in `gifts` (`migrations/0005_gifts.sql`, `0006_gift_limit.sql`): the code, the developer's note, the day it was made, its last day, whether it's revoked, how many times the app took it, and the cap (NULL for none). Nothing about who opened it.

- `https://reports.lyonslabs.net/gift/<code>` is the link to send. With the app installed it opens the app (a universal link: `/.well-known/apple-app-site-association` lists `/gift/*` for `PK7HCG46US.net.snowskeleton.snowdoku`). Otherwise it's a page with an "Open in Snowdoku" button (`snowdoku://gift/<code>`) and the App Store link.
- `POST /v1/gifts/<code>/redeem` (app header required): the app takes the gift. Answers `{ code, expires }` (`expires` null for forever) and counts it. `GET /v1/gifts/<code>` checks it again without counting; the app does that about once a day, so a revoked gift stops working there. Both answer 404 for an unknown code, 410 `{ error: "expired" | "revoked" }`, and are rate-limited. Only redeems count toward a gift's cap: past it, a redeem answers 410 `{ error: "used up" }`, while re-checks by those who already have it keep working.
- Admin: `GET /v1/admin/gifts` lists them, `POST /v1/admin/gifts` with `{ "expires": "YYYY-MM-DD" | null, "note": "…", "maxRedeems": n | null }` makes one (201, with its `url`), `DELETE /v1/admin/gifts/<code>` revokes one. The app's Settings → Gift Links does all three (on devices with the admin key).

`GET /v1/health` returns `{"ok":true}`.

`GET /privacy` redirects to the app's privacy policy on GitHub (`App/Resources/PrivacyPolicy.md` on the app repo's `main`, which is also what the App Store links to). There's no copy here.

## Develop

```sh
npm install
npm test            # vitest in the Workers runtime (Miniflare), with the migration applied
npm run typecheck
npx wrangler dev    # local server with a local D1
```

## Deploy

Cloudflare Workers Builds is connected to this repo. Its settings (Worker → Settings → Build) must be:

| Setting | Value |
|---|---|
| Build command | `npm test` |
| Deploy command | `npm run deploy` |
| Non-production branch deploy command | `npm run preview` |

- **Push to `main`**: tests, then `npm run deploy`: applies pending migrations to `snowdoku-reports`, then deploys to `reports.lyonslabs.net`.
- **Any other branch or pull request**: tests, then `npm run preview`: applies pending migrations to `snowdoku-reports-preview`, then publishes a *Preview* named after the branch (`https://<branch>-snowdoku-reports.isaac-6bd.workers.dev`; Cloudflare comments it on the pull request). Previews use the `previews` block in `wrangler.jsonc`: their own database and their own rate-limit counter, so they never touch real reports or production traffic.

**Migrations run before the code goes live, and only at deploy time.** Both scripts chain `wrangler d1 migrations apply … && wrangler …`, so a failed migration fails the deploy and the old code stays live. The Worker itself never changes the schema. On 2026-12-10 the dashboard's deploy command was a bare `wrangler deploy`, which put schema-3 code live without `0002_rating.sql`. To keep that from happening again, Wrangler's `build` command (`scripts/require-migrating-deploy.mjs`, run before every build) fails any Workers Builds deploy that wasn't started by `npm run deploy` or `npm run preview`. If a deploy fails with "Refusing to build", fix the deploy commands above. A `predeploy` hook (`scripts/require-production-branch.mjs`) also fails `npm run deploy` in Workers Builds for any branch but `main`, so a branch build with the production command set can't migrate production. Outside Workers Builds both checks do nothing, so a bare `npx wrangler deploy` by hand still skips migrations: deploy with `npm run deploy`.

`npm run preview` finds the preview database through `preview_database_id` on the `DB` binding (`wrangler d1 migrations apply DB --remote --preview`). That database is shared by every branch and is disposable. A migration on a branch is applied to it as soon as that branch deploys, so keep migrations append-only: never edit one that has run. Clear the reports with `npx wrangler d1 execute snowdoku-reports-preview --remote --command "DELETE FROM reports"`. Delete a branch's preview with `npx wrangler preview delete --name <branch>`.

By hand (signed in with `npx wrangler login`; Wrangler isn't installed globally):

```sh
npm run deploy    # production: migrate snowdoku-reports, then deploy
npm run preview   # migrate snowdoku-reports-preview, then a Preview named after the current branch
```

The custom domain `reports.lyonslabs.net` is set in `wrangler.jsonc`, and `deploy` keeps it attached.

When the report fields change, the app bumps `SolveReport.schema`. Add the new number to `SCHEMAS` in `src/validate.ts`, and a migration if the new fields need columns. Deploy that before shipping the app: reports with a schema the Worker doesn't know come back rejected as `unsupported schema`, and the app drops them.

## Reading the data

The scripts use the admin API, so they need the admin token (`$SNOWDOKU_ADMIN_TOKEN`, or Bitwarden Secrets Manager through `~/.local/bin/bws-get`, a local helper that prints a secret by name), not a Cloudflare login. Each takes `--local` (the `wrangler dev` server, with `ADMIN_TOKEN` in `.dev.vars`) or `--url <base>`.

```sh
npm run stats                           # how collection is going (--channel app_store, --unguided, --json)
npm run rejections                      # what was turned away (--samples, --clear)
./scripts/export.sh                     # exports/reports-<UTC date>.jsonl
./scripts/export.sh --since 2026-12-01  # only reports finished on or after that day (also --channel)
node scripts/export.mjs > reports.jsonl # to stdout
```

Each export line is one `SolveReport` with the app's own field names (rating and channel included), so the app's `Codable` types read it as is. For ad hoc SQL, export and load it locally, or (with a Cloudflare login) `npx wrangler d1 execute snowdoku-reports --remote --command "…"`. For a raw SQL backup, run `npx wrangler d1 export snowdoku-reports --remote --output backup.sql`.

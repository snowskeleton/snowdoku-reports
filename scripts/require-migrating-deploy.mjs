// Wrangler runs this before every build (the `build` command in wrangler.jsonc). In Cloudflare
// Workers Builds (WORKERS_CI=1) it fails the build unless Wrangler was started by `npm run deploy`
// or `npm run preview`, the scripts that apply pending D1 migrations first. A bare `wrangler
// deploy` in the dashboard's deploy command would put code live without its migrations, as it did
// on 2026-12-10; this turns that into a failed deploy. It never touches a database.

const script = process.env.npm_lifecycle_event;
if (process.env.WORKERS_CI === "1" && script !== "deploy" && script !== "preview") {
  console.error(
    "Refusing to build: in Workers Builds, deploy with `npm run deploy` (production) or " +
      "`npm run preview` (branches), which apply pending D1 migrations first. Set the deploy " +
      "commands under Worker → Settings → Build.",
  );
  process.exit(1);
}

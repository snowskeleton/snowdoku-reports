// `npm run predeploy` hook: runs before `npm run deploy` migrates the production database. In
// Workers Builds (WORKERS_CI=1) it fails unless the build is for `main`, so a branch build whose
// deploy command is wrongly set to `npm run deploy` cannot migrate production. It never touches
// a database. Outside Workers Builds it does nothing.

const branch = process.env.WORKERS_CI_BRANCH;
if (process.env.WORKERS_CI === "1" && branch !== "main") {
  console.error(
    `Refusing to run the production deploy for branch "${branch ?? "(unknown)"}". Only main may ` +
      "migrate production. Set the non-production branch deploy command to `npm run preview` " +
      "under Worker → Settings → Build.",
  );
  process.exit(1);
}

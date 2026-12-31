// Shared values. Kept out of index.ts: the Worker's main module may export only handlers.

/** The header the app sends with its (non-secret) client token. */
export const CLIENT_HEADER = "X-Snowdoku-Client";

/** Most rejection rows kept. Past it, rejections already listed are still counted, new ones aren't. */
export const MAX_REJECTIONS = 5000;

/** The app's privacy policy, as of the released version (the app repo's `main`). This server keeps no copy. */
export const PRIVACY_POLICY_URL = "https://github.com/snowskeleton/snowdoku/blob/main/App/Resources/PrivacyPolicy.md";

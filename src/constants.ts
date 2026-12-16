// Shared values. Kept out of index.ts: the Worker's main module may export only handlers.

/** The header the app sends with its (non-secret) client token. */
export const CLIENT_HEADER = "X-Snowdoku-Client";

/** Most rejection rows kept. Past it, rejections already listed are still counted, new ones aren't. */
export const MAX_REJECTIONS = 5000;

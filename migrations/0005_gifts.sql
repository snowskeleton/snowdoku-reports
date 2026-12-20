-- Gift links: each unlocks the app without ads, with no subscription, for whoever opens it. The
-- developer makes them through the admin API (the app's Debug-key screens). `expires` is the last
-- UTC day the gift works, NULL for never. `redeemed` counts how often the app took the link; nothing
-- says who did (no device ids, no addresses), so a revoked gift ends for every holder at their next check.
CREATE TABLE gifts (
  code     TEXT PRIMARY KEY,
  note     TEXT,                       -- the developer's own label: who it was for
  created  TEXT NOT NULL,              -- UTC day
  expires  TEXT,                       -- last UTC day it works, YYYY-MM-DD; NULL = never
  revoked  INTEGER NOT NULL DEFAULT 0,
  redeemed INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

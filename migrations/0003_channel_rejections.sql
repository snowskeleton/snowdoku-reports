-- Schema 4: which build sent the report (debug, testflight, app_store or unknown). NULL for older
-- schemas, which didn't say.
ALTER TABLE reports ADD COLUMN channel TEXT;

CREATE INDEX reports_channel ON reports (channel);

-- Reports the Worker turned away, so a bad app build shows up instead of vanishing (the app drops
-- rejected reports from its queue). One row per report and error, counted when sent again; a whole
-- request that couldn't be read (bad gzip or JSON) has no report id and is counted by its error and
-- app version. `sample` is the start of the offending report as sent. Like `reports`: no IP
-- addresses, headers or receive times; `day` is the report's own day when it had a readable one.
CREATE TABLE rejections (
  key         TEXT PRIMARY KEY,          -- report id (or "request") + error + app version
  report_id   TEXT,
  error       TEXT NOT NULL,
  schema      INTEGER,
  app_version TEXT,
  platform    TEXT,
  channel     TEXT,
  day         TEXT,
  count       INTEGER NOT NULL DEFAULT 1,
  sample      TEXT
) WITHOUT ROWID;

CREATE INDEX rejections_day ON rejections (day);

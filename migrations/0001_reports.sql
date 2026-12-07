-- One row per solve report (SolveReport in the app), keyed by the game's id so a report uploaded
-- twice is stored once. No IP addresses, headers or receive times are kept.
CREATE TABLE reports (
  id              TEXT PRIMARY KEY,          -- the game's UUID (lowercased)
  schema          INTEGER NOT NULL,
  app_version     TEXT NOT NULL,
  platform        TEXT NOT NULL,
  day             TEXT NOT NULL,             -- UTC day the game was finished, YYYY-MM-DD
  kind            TEXT NOT NULL,             -- random | daily | practice | drill
  puzzle          TEXT NOT NULL,             -- 81 digits, 0 = empty
  start           TEXT,                      -- a drill's starting position
  difficulty      INTEGER NOT NULL,          -- Difficulty raw value, 1 (beginner) … 7 (impossible)
  hardest         TEXT NOT NULL,             -- Technique raw value
  drill_technique TEXT,
  solver_level    TEXT,                      -- Level raw value from before the game, or NULL
  seconds         REAL NOT NULL,
  mistakes        INTEGER NOT NULL,
  hints_used      INTEGER NOT NULL,
  move_count      INTEGER NOT NULL,
  moves           TEXT NOT NULL              -- JSON array of TechniqueMove
) WITHOUT ROWID;

CREATE INDEX reports_day          ON reports (day);
CREATE INDEX reports_schema       ON reports (schema);
CREATE INDEX reports_app_version  ON reports (app_version);
CREATE INDEX reports_platform     ON reports (platform);
CREATE INDEX reports_kind         ON reports (kind);
CREATE INDEX reports_difficulty   ON reports (difficulty);
CREATE INDEX reports_hardest      ON reports (hardest);
CREATE INDEX reports_drill        ON reports (drill_technique);
CREATE INDEX reports_solver_level ON reports (solver_level);
CREATE INDEX reports_seconds      ON reports (seconds);
CREATE INDEX reports_mistakes     ON reports (mistakes);
CREATE INDEX reports_hints_used   ON reports (hints_used);

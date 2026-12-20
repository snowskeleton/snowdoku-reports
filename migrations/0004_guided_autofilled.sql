-- Schema 5: whether the game was played in guided mode (1/0; every move there is an answer-level
-- hint, so hint stats leave these out) and how many cells Finish filled (those cells have no moves).
-- NULL for older schemas, which didn't say.
ALTER TABLE reports ADD COLUMN guided INTEGER;
ALTER TABLE reports ADD COLUMN auto_filled INTEGER;

CREATE INDEX reports_guided ON reports (guided);

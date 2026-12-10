-- The player's optional 1–5 star rating of the puzzle (schema 3). NULL when none was given, and for
-- schema 2 reports. A report sent again with a rating fills it in on the row already stored.
ALTER TABLE reports ADD COLUMN rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);

CREATE INDEX reports_rating ON reports (rating);

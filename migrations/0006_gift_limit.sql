-- Gift links can cap how many times the app may take them. NULL = no cap. Only redeems count (the
-- app taking a link it was opened with), never its daily re-checks, so holders keep their gift after
-- the cap is reached; only new redeems are turned away.
ALTER TABLE gifts ADD COLUMN max_redeems INTEGER;

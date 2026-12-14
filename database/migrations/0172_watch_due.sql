CREATE INDEX CONCURRENTLY IF NOT EXISTS member_watches_due ON member_watches(next_run) WHERE next_run IS NOT NULL;

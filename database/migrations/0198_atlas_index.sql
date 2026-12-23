CREATE INDEX CONCURRENTLY IF NOT EXISTS atlas_editions_latest ON atlas_editions(subject,id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_source_sync_logs_source_time ON source_sync_logs (source_id, run_at DESC);

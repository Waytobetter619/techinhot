CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_source_cost_ledger_source_time ON source_cost_ledger (source_id, created_at DESC);

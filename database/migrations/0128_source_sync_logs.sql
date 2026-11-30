CREATE TABLE IF NOT EXISTS source_sync_logs (
    id                  BIGSERIAL PRIMARY KEY,
    source_id           BIGINT NOT NULL REFERENCES source_registry(id) ON DELETE CASCADE,
    run_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fetched_count       INTEGER NOT NULL DEFAULT 0,
    filtered_count      INTEGER NOT NULL DEFAULT 0,
    pushed_count        INTEGER NOT NULL DEFAULT 0,
    selected_count      INTEGER NOT NULL DEFAULT 0,
    duration_ms         INTEGER NOT NULL DEFAULT 0,
    status              VARCHAR(16) NOT NULL CHECK (status IN ('success', 'partial', 'failed')),
    error_detail        TEXT
);

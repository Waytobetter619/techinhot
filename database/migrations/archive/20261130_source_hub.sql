BEGIN;

CREATE TABLE IF NOT EXISTS source_registry (
    id                  BIGSERIAL PRIMARY KEY,
    name                VARCHAR(200) NOT NULL,
    channel_type        VARCHAR(32) NOT NULL CHECK (channel_type IN ('rss', 'rsshub', 'wechat', 'webpage_watch', 'trend_radar')),
    feed_url            TEXT NOT NULL,
    site_url            TEXT,
    external_feed_id    VARCHAR(128),
    industry_tag        VARCHAR(64) NOT NULL DEFAULT '未分类',
    tier                VARCHAR(8) NOT NULL DEFAULT 'T2' CHECK (tier IN ('T1', 'T2', 'T3')),
    status              VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'error')),
    poll_interval_min   INTEGER NOT NULL DEFAULT 30,
    daily_budget_cny    NUMERIC(10, 4) NOT NULL DEFAULT 5.0000,
    whitelist_keywords  TEXT[] NOT NULL DEFAULT '{}',
    blacklist_keywords  TEXT[] NOT NULL DEFAULT '{}',
    last_checked_at     TIMESTAMPTZ,
    last_article_at     TIMESTAMPTZ,
    error_count         INTEGER NOT NULL DEFAULT 0,
    error_msg           TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_type, feed_url)
);

CREATE INDEX IF NOT EXISTS idx_source_registry_industry ON source_registry (industry_tag);
CREATE INDEX IF NOT EXISTS idx_source_registry_status ON source_registry (status);
CREATE INDEX IF NOT EXISTS idx_source_registry_external_id ON source_registry (external_feed_id);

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

CREATE INDEX IF NOT EXISTS idx_source_sync_logs_source_time ON source_sync_logs (source_id, run_at DESC);

CREATE TABLE IF NOT EXISTS source_cost_ledger (
    id                  BIGSERIAL PRIMARY KEY,
    source_id           BIGINT NOT NULL REFERENCES source_registry(id) ON DELETE CASCADE,
    article_id          VARCHAR(128),
    stage               VARCHAR(32) NOT NULL CHECK (stage IN ('prescreen', 'score_1', 'score_2', 'cluster', 'summary')),
    model_name          VARCHAR(64) NOT NULL,
    prompt_tokens       INTEGER NOT NULL DEFAULT 0,
    completion_tokens   INTEGER NOT NULL DEFAULT 0,
    cost_cny            NUMERIC(12, 6) NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_source_cost_ledger_source_time ON source_cost_ledger (source_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_source_cost_ledger_created_at ON source_cost_ledger (created_at DESC);

CREATE OR REPLACE VIEW v_source_7d_metrics AS
WITH sync_7d AS (
    SELECT source_id, COALESCE(SUM(fetched_count), 0) AS fetched_7d,
           COALESCE(SUM(filtered_count), 0) AS filtered_7d,
           COALESCE(SUM(pushed_count), 0) AS pushed_7d,
           COALESCE(SUM(selected_count), 0) AS selected_7d
    FROM source_sync_logs WHERE run_at >= NOW() - INTERVAL '7 days' GROUP BY source_id
),
cost_7d AS (
    SELECT source_id, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens_7d,
           COALESCE(SUM(cost_cny), 0) AS total_cost_cny_7d
    FROM source_cost_ledger WHERE created_at >= NOW() - INTERVAL '7 days' GROUP BY source_id
)
SELECT r.id, r.name, r.channel_type, r.industry_tag, r.tier, r.status, r.daily_budget_cny,
       r.last_checked_at, r.last_article_at, r.error_msg,
       COALESCE(s.fetched_7d, 0) AS fetched_7d, COALESCE(s.pushed_7d, 0) AS pushed_7d,
       COALESCE(s.selected_7d, 0) AS selected_7d, COALESCE(c.total_tokens_7d, 0) AS total_tokens_7d,
       COALESCE(c.total_cost_cny_7d, 0) AS total_cost_cny_7d,
       CASE WHEN COALESCE(s.selected_7d, 0) > 0
            THEN ROUND(COALESCE(c.total_cost_cny_7d, 0) / s.selected_7d, 4) ELSE NULL END AS cost_per_selected_cny
FROM source_registry r
LEFT JOIN sync_7d s ON s.source_id = r.id
LEFT JOIN cost_7d c ON c.source_id = r.id;

COMMIT;

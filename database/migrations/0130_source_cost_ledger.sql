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

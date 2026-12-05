CREATE TABLE IF NOT EXISTS techin_history (
  source_id text NOT NULL,
  url_key text NOT NULL,
  url text NOT NULL,
  title text NOT NULL,
  published_at timestamptz NOT NULL,
  metadata jsonb NOT NULL,
  PRIMARY KEY (source_id, url_key)
);

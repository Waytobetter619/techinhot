CREATE TABLE pool_labels (
  source_id text PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  industries text[] NOT NULL DEFAULT '{}',
  topics text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

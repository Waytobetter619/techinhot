CREATE TABLE source_canary_results (
  source_id text NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  checked_on date NOT NULL,
  checked_at timestamptz NOT NULL,
  status text NOT NULL CHECK(status IN ('passed','degraded','unavailable')),
  sample_count integer NOT NULL,
  coverage jsonb NOT NULL,
  PRIMARY KEY(source_id, checked_on)
);

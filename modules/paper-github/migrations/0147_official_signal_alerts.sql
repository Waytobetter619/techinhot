CREATE TABLE official_signal_alerts (
  repo text NOT NULL,
  fingerprint text NOT NULL,
  project_term text NOT NULL,
  detected_at timestamptz NOT NULL,
  channels jsonb NOT NULL,
  PRIMARY KEY(repo, fingerprint)
);

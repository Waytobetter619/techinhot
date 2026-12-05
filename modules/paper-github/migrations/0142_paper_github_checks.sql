CREATE TABLE IF NOT EXISTS paper_github_checks (
  repo text PRIMARY KEY,
  checked_at timestamptz NOT NULL,
  status text NOT NULL
);

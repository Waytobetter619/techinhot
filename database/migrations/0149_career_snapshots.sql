CREATE TABLE career_snapshots (
  board_url text PRIMARY KEY,
  checked_at timestamptz NOT NULL,
  jobs jsonb NOT NULL
);

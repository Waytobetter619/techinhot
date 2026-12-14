CREATE TABLE shared_watches (
  watch_id uuid PRIMARY KEY REFERENCES member_watches(id) ON DELETE CASCADE,
  shared_at timestamptz NOT NULL DEFAULT now()
);

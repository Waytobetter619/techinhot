CREATE TABLE discovery_topics (
  watch_id uuid PRIMARY KEY REFERENCES member_watches(id) ON DELETE CASCADE,
  next_run timestamptz NOT NULL DEFAULT now()
);

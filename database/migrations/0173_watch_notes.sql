CREATE TABLE watch_notes (
  watch_id uuid NOT NULL REFERENCES member_watches(id) ON DELETE CASCADE,
  version integer NOT NULL,
  body text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(watch_id,version)
);

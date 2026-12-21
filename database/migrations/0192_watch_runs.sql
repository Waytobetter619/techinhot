CREATE TABLE watch_runs (
  watch_id uuid NOT NULL REFERENCES member_watches(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL CHECK(outcome IN ('fetch_failed','empty','ok')),
  fetched integer NOT NULL DEFAULT 0,
  matched integer NOT NULL DEFAULT 0,
  changed integer NOT NULL DEFAULT 0,
  PRIMARY KEY(watch_id,checked_at)
);

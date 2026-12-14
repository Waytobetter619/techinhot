CREATE TABLE watch_evidence (
  watch_id uuid NOT NULL REFERENCES member_watches(id) ON DELETE CASCADE,
  url_key text NOT NULL,
  revision integer NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  excerpt text NOT NULL,
  published_at timestamptz,
  observed_at timestamptz NOT NULL DEFAULT now(),
  digest text NOT NULL,
  PRIMARY KEY(watch_id,url_key,revision)
);

CREATE TABLE method_links (
  fingerprint text PRIMARY KEY,
  article_id text NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision text NOT NULL,
  profile text NOT NULL,
  score int NOT NULL,
  hints text[] NOT NULL,
  snippet text NOT NULL,
  relation text NOT NULL DEFAULT 'candidate',
  quote text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '',
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','accepted','rejected')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

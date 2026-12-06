CREATE TABLE IF NOT EXISTS paper_github_mentions (
  article_id text PRIMARY KEY REFERENCES articles (id) ON DELETE CASCADE,
  paper_url text NOT NULL,
  paper_title text NOT NULL,
  published_at timestamptz NOT NULL,
  backfill boolean NOT NULL,
  repos text[] NOT NULL
);

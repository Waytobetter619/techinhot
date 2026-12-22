CREATE TABLE paper_news_checks (
  article_id text NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  paper_id text NOT NULL,
  repo text NOT NULL,
  news_digest text NOT NULL,
  paper_title text NOT NULL,
  paper_version integer NOT NULL,
  paper_date date NOT NULL,
  version_date date NOT NULL,
  commit_sha text NOT NULL,
  commit_at timestamptz NOT NULL,
  commit_subject text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, paper_id, repo)
);

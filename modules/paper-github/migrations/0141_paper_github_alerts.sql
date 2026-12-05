CREATE TABLE IF NOT EXISTS paper_github_alerts (
  paper_id text NOT NULL,
  repo text NOT NULL,
  paper_title text NOT NULL,
  paper_at timestamptz NOT NULL,
  commit_sha text NOT NULL,
  commit_at timestamptz NOT NULL,
  papers_7d integer NOT NULL,
  papers_prior_28d integer NOT NULL,
  commits_7d integer NOT NULL,
  commits_prior_28d integer NOT NULL,
  detected_at timestamptz NOT NULL,
  PRIMARY KEY (paper_id, repo)
);

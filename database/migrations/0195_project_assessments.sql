CREATE TABLE project_assessments (
  origin text NOT NULL,
  repo text NOT NULL,
  commit_sha text NOT NULL,
  result jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  auto_refresh boolean NOT NULL DEFAULT false,
  PRIMARY KEY (origin, repo)
);

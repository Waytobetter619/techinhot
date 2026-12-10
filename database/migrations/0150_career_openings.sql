CREATE TABLE career_openings (
  board_url text NOT NULL,
  job_url text NOT NULL,
  title text NOT NULL,
  first_seen timestamptz NOT NULL,
  PRIMARY KEY(board_url,job_url)
);

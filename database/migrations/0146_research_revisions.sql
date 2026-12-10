CREATE TABLE research_revisions (
  report_id uuid NOT NULL REFERENCES research_reports(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  body text NOT NULL,
  note text NOT NULL DEFAULT '',
  author text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(report_id,version)
);

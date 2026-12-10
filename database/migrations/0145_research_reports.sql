CREATE TABLE research_reports (
  id uuid PRIMARY KEY,
  topic text NOT NULL,
  repo text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  coverage jsonb NOT NULL,
  evidence jsonb NOT NULL
);

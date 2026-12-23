CREATE TABLE research_paper_texts (
  paper text PRIMARY KEY,
  snapshot text NOT NULL,
  abstract text NOT NULL,
  readme text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

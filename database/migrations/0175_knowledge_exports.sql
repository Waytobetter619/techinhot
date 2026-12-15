CREATE TABLE knowledge_exports (
  team_id uuid NOT NULL REFERENCES teams(id),
  kb text NOT NULL,
  article_id text NOT NULL,
  digest text,
  remote_id text,
  state text NOT NULL CHECK (state IN ('queued','indexing','ready','removing','failed')),
  attempts int NOT NULL DEFAULT 0,
  due_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(team_id,kb,article_id),
  UNIQUE(kb,remote_id)
);

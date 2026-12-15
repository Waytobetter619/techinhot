CREATE TABLE knowledge_assessments (
  id bigserial PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id),
  subject text NOT NULL,
  version text NOT NULL,
  finding text NOT NULL,
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decision text CHECK (decision IN ('确认','误报','跟进')),
  reviewer uuid REFERENCES team_members(id),
  reviewed_at timestamptz,
  UNIQUE(team_id,subject,id)
);

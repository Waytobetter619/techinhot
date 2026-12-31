CREATE TABLE source_shortlist (
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  source_id text NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id,source_id)
);

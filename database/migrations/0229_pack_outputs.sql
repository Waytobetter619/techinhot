CREATE TABLE pack_outputs (
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  dependent_id uuid NOT NULL REFERENCES pack_dependents(id) ON DELETE CASCADE,
  bucket text NOT NULL,
  versions jsonb NOT NULL,
  records jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(dependent_id,bucket)
);

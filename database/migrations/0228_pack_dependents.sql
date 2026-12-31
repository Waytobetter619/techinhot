CREATE TABLE pack_dependents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('brief','library')),
  name text NOT NULL,
  pack_ids uuid[] NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  UNIQUE(member_id,kind,name)
);

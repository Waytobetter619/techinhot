CREATE TABLE source_requests (
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('address','query')),
  payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(id),
  UNIQUE(member_id,fingerprint)
);

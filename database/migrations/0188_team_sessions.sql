CREATE TABLE IF NOT EXISTS team_sessions (
  token_hash text PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days'
);

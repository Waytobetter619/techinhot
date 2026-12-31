CREATE TABLE pack_history (
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  pack_id uuid NOT NULL,
  version integer NOT NULL,
  action text NOT NULL CHECK (action IN ('edited','deleted')),
  snapshot jsonb NOT NULL,
  notes jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id,pack_id,version)
);

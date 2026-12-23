CREATE TABLE deal_reviews (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES team_members(id),
  fingerprint text NOT NULL,
  decision text NOT NULL CHECK(decision IN ('confirmed','excluded','pending')),
  buyer text NOT NULL,
  seller text NOT NULL,
  reference text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(team_id,fingerprint)
);

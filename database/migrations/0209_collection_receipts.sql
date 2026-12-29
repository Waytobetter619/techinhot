CREATE TABLE collection_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid REFERENCES team_members(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '20 minutes',
  consumed_at timestamptz
);

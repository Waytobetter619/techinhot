CREATE TABLE source_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  source_id text REFERENCES sources(id) ON DELETE CASCADE,
  name text NOT NULL,
  reason text NOT NULL,
  topic text NOT NULL,
  search_term text NOT NULL,
  assisted boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decision text NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','approved','rejected')),
  reviewed_at timestamptz,
  verified_url text,
  CHECK ((decision='pending')=(reviewed_at IS NULL)),
  CHECK ((decision='approved' AND source_id IS NULL)=(verified_url IS NOT NULL)),
  UNIQUE(member_id,fingerprint)
);

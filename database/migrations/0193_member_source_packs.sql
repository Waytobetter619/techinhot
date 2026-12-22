CREATE TABLE member_source_packs (
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  industry text,
  full_feed boolean NOT NULL DEFAULT false,
  terms text[] NOT NULL DEFAULT '{}',
  sources text[] NOT NULL DEFAULT '{}',
  watches uuid[] NOT NULL DEFAULT '{}',
  articles text[] NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id,id)
);

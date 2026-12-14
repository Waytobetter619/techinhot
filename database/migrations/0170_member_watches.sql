CREATE TABLE member_watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('source','topic','address')),
  watch_key text NOT NULL,
  name text NOT NULL,
  source_id text REFERENCES sources(id) ON DELETE CASCADE,
  plan jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_run timestamptz,
  last_ok timestamptz,
  failures integer NOT NULL DEFAULT 0,
  CHECK ((kind='source')=(source_id IS NOT NULL)),
  CHECK ((kind='address')=(plan IS NOT NULL)),
  UNIQUE(member_id,kind,watch_key)
);

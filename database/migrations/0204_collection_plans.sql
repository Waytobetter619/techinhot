CREATE TABLE collection_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL UNIQUE,
  scope text NOT NULL,
  contract text NOT NULL,
  spec jsonb NOT NULL,
  checkpoint jsonb NOT NULL,
  next_run timestamptz DEFAULT now(),
  lease uuid,
  lease_until timestamptz,
  last_ok timestamptz,
  last_full timestamptz,
  failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

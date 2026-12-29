CREATE TABLE collection_runs (
  id bigserial PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES collection_plans(id) ON DELETE CASCADE,
  phase text NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  page integer NOT NULL,
  state text NOT NULL,
  found integer NOT NULL DEFAULT 0,
  added integer NOT NULL DEFAULT 0,
  revised integer NOT NULL DEFAULT 0,
  reason text,
  checked_at timestamptz NOT NULL DEFAULT now()
);

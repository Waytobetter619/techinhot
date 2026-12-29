CREATE TABLE collection_records (
  plan_id uuid NOT NULL REFERENCES collection_plans(id) ON DELETE CASCADE,
  native_id text NOT NULL,
  digest text NOT NULL,
  revision integer NOT NULL,
  payload jsonb NOT NULL,
  first_seen timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id,native_id)
);

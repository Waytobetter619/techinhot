CREATE TABLE collection_versions (
  plan_id uuid NOT NULL REFERENCES collection_plans(id) ON DELETE CASCADE,
  native_id text NOT NULL,
  revision integer NOT NULL,
  payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id,native_id,revision)
);

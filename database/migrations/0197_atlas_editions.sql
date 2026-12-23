CREATE TABLE atlas_editions (
  id bigserial PRIMARY KEY,
  subject text NOT NULL,
  version text NOT NULL,
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

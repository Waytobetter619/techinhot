CREATE TABLE collection_access (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  operation text NOT NULL,
  allowed_fields text[] NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY(team_id,operation)
);

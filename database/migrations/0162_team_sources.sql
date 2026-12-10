CREATE TABLE team_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES teams(id),
  name text NOT NULL,
  url text NOT NULL,
  UNIQUE(team_id,url)
);

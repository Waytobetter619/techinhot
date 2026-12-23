CREATE TABLE decision_cases (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES team_members(id),
  subject text NOT NULL,
  kind text NOT NULL,
  note text NOT NULL,
  estimate jsonb NOT NULL,
  assumptions jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL,
  closed_at timestamptz,
  outcome jsonb
);

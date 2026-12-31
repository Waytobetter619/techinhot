CREATE TABLE monitor_editions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  pack_id uuid NOT NULL,
  pack_name text NOT NULL,
  pack_version int NOT NULL,
  initial boolean NOT NULL,
  from_time timestamptz NOT NULL,
  until_time timestamptz NOT NULL,
  unread boolean NOT NULL,
  UNIQUE(member_id,pack_id,until_time)
);

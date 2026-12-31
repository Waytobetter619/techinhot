CREATE TABLE monitor_entries (
  edition uuid NOT NULL REFERENCES monitor_editions(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  pack_id uuid NOT NULL,
  fingerprint text NOT NULL,
  record_key text NOT NULL,
  revision int NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY(member_id,pack_id,fingerprint)
);

CREATE TABLE monitor_citations (
  member_id uuid NOT NULL,
  pack_id uuid NOT NULL,
  fingerprint text NOT NULL,
  record_key text NOT NULL,
  revision integer NOT NULL,
  PRIMARY KEY(member_id,pack_id,fingerprint,record_key),
  FOREIGN KEY(member_id,pack_id,fingerprint) REFERENCES monitor_entries(member_id,pack_id,fingerprint) ON DELETE CASCADE
);

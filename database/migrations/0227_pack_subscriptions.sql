CREATE TABLE pack_subscriptions (
  member_id uuid NOT NULL,
  pack_id uuid NOT NULL,
  industry text NOT NULL,
  baseline jsonb NOT NULL,
  notice jsonb,
  PRIMARY KEY(member_id,pack_id),
  UNIQUE(member_id,industry),
  FOREIGN KEY(member_id,pack_id) REFERENCES member_source_packs(member_id,id) ON DELETE CASCADE
);

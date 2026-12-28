CREATE TABLE pack_notes (
  member_id uuid NOT NULL,
  pack_id uuid NOT NULL,
  day date NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  pack_version integer NOT NULL,
  body text NOT NULL,
  citations text[] NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(member_id,pack_id,day,version),
  FOREIGN KEY(member_id,pack_id) REFERENCES member_source_packs(member_id,id) ON DELETE CASCADE
);

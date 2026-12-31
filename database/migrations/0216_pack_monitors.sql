CREATE TABLE pack_monitors (
  member_id uuid NOT NULL,
  pack_id uuid NOT NULL,
  cadence text NOT NULL CHECK (cadence IN ('hour','day','week','fortnight','month')),
  at_hour int NOT NULL CHECK (at_hour BETWEEN 0 AND 23),
  at_minute int NOT NULL CHECK (at_minute BETWEEN 0 AND 59),
  lookback int NOT NULL CHECK (lookback IN (0,1,7,30)),
  cutoff timestamptz NOT NULL,
  due timestamptz NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  PRIMARY KEY(member_id,pack_id),
  FOREIGN KEY(member_id,pack_id) REFERENCES member_source_packs(member_id,id) ON DELETE CASCADE
);

CREATE TABLE alert_outcomes (
  repo text NOT NULL,
  alert_key text NOT NULL,
  horizon_days integer NOT NULL CHECK (horizon_days IN (30,90)),
  detected_at timestamptz NOT NULL,
  assessed_at timestamptz NOT NULL,
  status text NOT NULL CHECK(status IN ('matched','no_match','incomplete')),
  next_event jsonb,
  lead_hours double precision,
  PRIMARY KEY(repo,alert_key,horizon_days)
);

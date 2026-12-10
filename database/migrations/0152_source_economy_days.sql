CREATE TABLE source_economy_days (
  source_id bigint NOT NULL REFERENCES source_registry(id) ON DELETE CASCADE,
  day date NOT NULL,
  priced_cny numeric,
  selected integer NOT NULL,
  first_count integer NOT NULL,
  mean_lead_hours double precision,
  over_budget boolean NOT NULL,
  PRIMARY KEY (source_id,day)
);

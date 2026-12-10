CREATE TABLE research_deliveries (
  report_id uuid NOT NULL REFERENCES research_reports(id) ON DELETE CASCADE,
  version integer NOT NULL,
  target text NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','sent','failed','unknown')),
  external_url text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(report_id,version,target)
);

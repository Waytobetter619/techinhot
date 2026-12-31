CREATE TABLE demand_trials (
  request_id uuid PRIMARY KEY REFERENCES source_requests(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK(stage IN ('testing','review','failed','active','rejected')),
  output jsonb,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  watch_id uuid REFERENCES member_watches(id) ON DELETE SET NULL,
  reason text
);

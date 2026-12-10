CREATE TABLE partner_session_health (
  platform text NOT NULL,
  account text NOT NULL,
  expires_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL,
  PRIMARY KEY(platform,account)
);

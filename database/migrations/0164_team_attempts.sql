CREATE TABLE team_token_attempts (
  attempt_id bigint PRIMARY KEY REFERENCES receipt_attempts(id),
  team_id uuid NOT NULL REFERENCES teams(id),
  month date NOT NULL,
  reserved bigint NOT NULL CHECK (reserved > 0),
  charged bigint CHECK (charged >= 0)
);

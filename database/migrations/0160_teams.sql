CREATE TABLE teams (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  monthly_tokens bigint NOT NULL CHECK (monthly_tokens BETWEEN 0 AND 9007199254740991)
);

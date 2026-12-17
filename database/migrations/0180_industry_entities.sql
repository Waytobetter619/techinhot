CREATE TABLE industry_entities (
  record_key text NOT NULL REFERENCES industry_documents(record_key) ON DELETE CASCADE,
  entity_key text NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  aliases text[] NOT NULL,
  mentions jsonb NOT NULL,
  PRIMARY KEY(record_key,entity_key)
);

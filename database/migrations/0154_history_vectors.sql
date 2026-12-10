CREATE TABLE history_vectors (
  source_id text NOT NULL,
  url_key text NOT NULL,
  model text NOT NULL,
  title text NOT NULL,
  embedding real[] NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(source_id,url_key,model),
  FOREIGN KEY(source_id,url_key) REFERENCES techin_history(source_id,url_key) ON DELETE CASCADE,
  CHECK(cardinality(embedding)=1024)
);

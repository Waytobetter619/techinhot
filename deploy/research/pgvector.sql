-- Apply with psql in autocommit mode after migrating the application database.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE INDEX CONCURRENTLY IF NOT EXISTS history_vectors_cosine ON history_vectors
  USING hnsw ((embedding::vector(1024)) vector_cosine_ops);

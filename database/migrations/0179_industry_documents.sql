CREATE TABLE industry_documents (
  record_key text PRIMARY KEY,
  article_id text REFERENCES publications(article_id) ON DELETE CASCADE,
  watch_id uuid,
  url_key text,
  revision integer NOT NULL,
  digest text NOT NULL,
  extractor text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (watch_id,url_key,revision) REFERENCES watch_evidence(watch_id,url_key,revision) ON DELETE CASCADE,
  CHECK ((article_id IS NOT NULL AND watch_id IS NULL AND url_key IS NULL) OR
         (article_id IS NULL AND watch_id IS NOT NULL AND url_key IS NOT NULL))
);

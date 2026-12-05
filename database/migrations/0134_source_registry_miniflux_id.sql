CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_source_registry_miniflux_id ON source_registry (external_feed_id) WHERE external_feed_id LIKE 'miniflux-%';

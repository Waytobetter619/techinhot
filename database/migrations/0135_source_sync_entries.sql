CREATE TABLE source_sync_entries (
    source_id BIGINT NOT NULL REFERENCES source_registry(id) ON DELETE CASCADE,
    entry_id BIGINT NOT NULL,
    pushed BOOLEAN NOT NULL,
    PRIMARY KEY (source_id, entry_id)
);

CREATE INDEX CONCURRENTLY IF NOT EXISTS research_evidence_relations ON research_reports USING gin(evidence jsonb_path_ops) WHERE edition_snapshot IS NULL;

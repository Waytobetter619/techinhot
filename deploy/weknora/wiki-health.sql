-- WeKnora 0.9.1. Run as a local operator with psql. Do not replay deleted sources.
BEGIN READ ONLY;
WITH kb AS (
  SELECT id,tenant_id,indexing_strategy->>'wiki_enabled' AS wiki,
    wiki_config->>'auto_generate' AS automatic
  FROM knowledge_bases WHERE deleted_at IS NULL
), docs AS (
  SELECT k.knowledge_base_id, k.id, k.deleted_at, k.parse_status,
    EXISTS (SELECT 1 FROM wiki_pages p WHERE p.knowledge_base_id=k.knowledge_base_id
      AND p.deleted_at IS NULL AND p.status='published'
      AND p.source_refs::jsonb ? k.id::text) AS linked
  FROM knowledges k JOIN kb ON k.knowledge_base_id=kb.id AND k.tenant_id=kb.tenant_id
  WHERE kb.wiki='true'
)
SELECT kb.wiki,kb.automatic,
  (SELECT count(*) FROM docs d WHERE d.knowledge_base_id=kb.id AND deleted_at IS NULL) AS active,
  (SELECT count(*) FROM docs d WHERE d.knowledge_base_id=kb.id AND deleted_at IS NULL AND linked) AS with_page,
  (SELECT count(*) FROM task_pending_ops t WHERE t.scope_id=kb.id AND t.tenant_id=kb.tenant_id
    AND t.task_type='wiki:ingest') AS queued,
  (SELECT count(*) FROM task_dead_letters t WHERE t.scope_id=kb.id AND t.tenant_id=kb.tenant_id
    AND t.task_type='wiki:ingest' AND EXISTS (
      SELECT 1 FROM docs d WHERE d.knowledge_base_id=kb.id AND d.deleted_at IS NULL
      AND (t.related_id=d.id OR position(d.id IN t.payload::text)>0))) AS failed_live,
  (SELECT count(*) FROM task_dead_letters t WHERE t.scope_id=kb.id AND t.tenant_id=kb.tenant_id
    AND t.task_type='wiki:ingest' AND EXISTS (
      SELECT 1 FROM docs d WHERE d.knowledge_base_id=kb.id AND d.deleted_at IS NOT NULL
      AND (t.related_id=d.id OR position(d.id IN t.payload::text)>0))) AS failed_deleted
FROM kb WHERE kb.wiki='true';
COMMIT;

-- Reprocessing can retain earlier chunk IDs. Count only current, scoped evidence.
BEGIN READ ONLY;
WITH refs AS (
  SELECT p.id, p.knowledge_base_id, p.source_refs, r.chunk_id
  FROM wiki_pages p
  JOIN knowledge_bases kb ON kb.id=p.knowledge_base_id AND kb.deleted_at IS NULL
  LEFT JOIN LATERAL jsonb_array_elements_text(p.chunk_refs::jsonb) r(chunk_id) ON true
  WHERE p.deleted_at IS NULL AND p.status='published' AND p.page_type IN ('entity','concept')
    AND kb.indexing_strategy->>'wiki_enabled'='true'
), evidence AS (
  SELECT r.id, r.knowledge_base_id, count(r.chunk_id) AS listed, count(k.id) AS live
  FROM refs r
  LEFT JOIN chunks c ON c.id=r.chunk_id AND c.deleted_at IS NULL AND c.index_status='ready'
  LEFT JOIN knowledges k ON k.id=c.knowledge_id AND k.knowledge_base_id=r.knowledge_base_id
    AND k.deleted_at IS NULL AND r.source_refs::jsonb ? k.id
  GROUP BY r.id,r.knowledge_base_id
)
SELECT count(*) AS entity_concept_pages, count(*) FILTER (WHERE live>0) AS with_live_evidence,
  count(*) FILTER (WHERE live=0) AS without_live_evidence,
  sum(live) AS live_refs, sum(listed-live) AS unresolved_refs
FROM evidence GROUP BY knowledge_base_id;
COMMIT;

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

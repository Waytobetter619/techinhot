-- Each outbound attempt is counted once. Reading a cached receipt has no attempt
-- of its own. Match only calls with an article owner, never cross-article cards,
-- story digests, dataset-wide calls, or a coincidentally similar receipt subject.
CREATE VIEW v_source_model_costs AS
SELECT -a.id AS id, s.id AS source_id, article.id AS article_id, r.purpose AS stage,
       a.model AS model_name, a.status AS attempt_status,
       CASE WHEN (a.usage->>'prompt_tokens') ~ '^[0-9]{1,15}$'
            THEN (a.usage->>'prompt_tokens')::bigint END AS prompt_tokens,
       CASE WHEN (a.usage->>'completion_tokens') ~ '^[0-9]{1,15}$'
            THEN (a.usage->>'completion_tokens')::bigint END AS completion_tokens,
       CASE WHEN a.cost_basis = 'actual' AND a.currency = 'CNY' THEN a.cost END AS cost_cny,
       a.cost AS native_amount, a.currency, COALESCE(a.cost_basis, 'unknown') AS cost_basis,
       a.started_at AS created_at
FROM receipt_attempts a
JOIN receipts r ON r.id = a.receipt_id
JOIN articles article ON article.id = substring(r.subject FROM '^article:([a-zA-Z0-9_-]+)(?:[@:#]|$)')
-- Publisher reconciliation can change articles.source_id. Credit the first
-- discovery, with a deterministic tie-break and a fallback for older imports.
JOIN source_registry s ON s.external_feed_id LIKE 'miniflux-%' AND s.external_feed_id = COALESCE((
    SELECT d.source_id FROM article_discoveries d WHERE d.article_id = article.id
    ORDER BY d.discovered_at, d.source_id LIMIT 1
), article.source_id)
WHERE a.origin = 'live' AND a.status <> 'pending' AND a.model IS NOT NULL
  AND r.purpose IN ('prefilter_article', 'score_article', 'structure_article', 'understand_article',
                    'mend_wording', 'summarize_article', 'translate_body', 'group_article', 'group_review', 'group_signal');

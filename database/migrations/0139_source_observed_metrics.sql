CREATE OR REPLACE VIEW v_source_7d_metrics AS
WITH sync_7d AS (
    SELECT source_id, SUM(fetched_count) AS fetched, SUM(pushed_count) AS pushed, SUM(selected_count) AS selected
    FROM source_sync_logs WHERE run_at BETWEEN NOW() - INTERVAL '7 days' AND NOW() GROUP BY source_id
),
managed AS (
    SELECT r.id, s.id AS core_id FROM source_registry r JOIN sources s ON s.id = r.external_feed_id
    WHERE r.external_feed_id LIKE 'miniflux-%'
),
selected_7d AS (
    -- One current public selection per article, by the publication's release time.
    SELECT m.id, COUNT(*) AS selected FROM publications p
    JOIN managed m ON m.core_id = COALESCE((
        SELECT d.source_id FROM article_discoveries d WHERE d.article_id = p.article_id
        ORDER BY d.discovered_at, d.source_id LIMIT 1
    ), p.source_id)
    WHERE p.selected AND p.visibility = 'public' AND p.visible_after BETWEEN NOW() - INTERVAL '7 days' AND NOW()
    GROUP BY m.id
),
cost_entries AS (
    SELECT source_id, prompt_tokens, completion_tokens, cost_cny FROM v_source_model_costs
    WHERE created_at BETWEEN NOW() - INTERVAL '7 days' AND NOW()
    UNION ALL
    SELECT l.source_id, l.prompt_tokens, l.completion_tokens, l.cost_cny FROM source_cost_ledger l
    WHERE l.created_at BETWEEN NOW() - INTERVAL '7 days' AND NOW()
      AND NOT EXISTS (SELECT 1 FROM managed m WHERE m.id = l.source_id)
),
cost_7d AS (
    SELECT source_id, SUM(prompt_tokens + completion_tokens)::bigint AS tokens, SUM(cost_cny) AS amount,
           COUNT(*) FILTER (WHERE cost_cny IS NULL) AS unpriced,
           COUNT(*) FILTER (WHERE prompt_tokens IS NULL OR completion_tokens IS NULL) AS missing_usage
    FROM cost_entries GROUP BY source_id
),
totals AS (
    SELECT r.id, r.name, r.channel_type, r.industry_tag, r.tier, r.status, r.daily_budget_cny,
           r.last_checked_at, r.last_article_at, r.error_msg, COALESCE(s.fetched, 0) AS fetched_7d,
           COALESCE(s.pushed, 0) AS pushed_7d,
           COALESCE(CASE WHEN m.id IS NULL THEN s.selected ELSE p.selected END, 0) AS selected_7d,
           CASE WHEN COALESCE(c.missing_usage, 0) = 0 THEN COALESCE(c.tokens, 0) END AS total_tokens_7d,
           CASE WHEN COALESCE(c.unpriced, 0) = 0 THEN COALESCE(c.amount, 0) END AS total_cost_cny_7d,
           COALESCE(c.unpriced, 0) AS unpriced_calls_7d
    FROM source_registry r LEFT JOIN managed m ON m.id = r.id
    LEFT JOIN sync_7d s ON s.source_id = r.id LEFT JOIN selected_7d p ON p.id = r.id
    LEFT JOIN cost_7d c ON c.source_id = r.id
)
SELECT id, name, channel_type, industry_tag, tier, status, daily_budget_cny, last_checked_at, last_article_at,
       error_msg, fetched_7d, pushed_7d, selected_7d, total_tokens_7d, total_cost_cny_7d,
       ROUND(total_cost_cny_7d / NULLIF(selected_7d, 0), 4) AS cost_per_selected_cny, unpriced_calls_7d
FROM totals;

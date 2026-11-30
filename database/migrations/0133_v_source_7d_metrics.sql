CREATE OR REPLACE VIEW v_source_7d_metrics AS
WITH sync_7d AS (
    SELECT source_id, COALESCE(SUM(fetched_count), 0) AS fetched_7d,
           COALESCE(SUM(filtered_count), 0) AS filtered_7d,
           COALESCE(SUM(pushed_count), 0) AS pushed_7d,
           COALESCE(SUM(selected_count), 0) AS selected_7d
    FROM source_sync_logs WHERE run_at >= NOW() - INTERVAL '7 days' GROUP BY source_id
),
cost_7d AS (
    SELECT source_id, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens_7d,
           COALESCE(SUM(cost_cny), 0) AS total_cost_cny_7d
    FROM source_cost_ledger WHERE created_at >= NOW() - INTERVAL '7 days' GROUP BY source_id
)
SELECT r.id, r.name, r.channel_type, r.industry_tag, r.tier, r.status, r.daily_budget_cny,
       r.last_checked_at, r.last_article_at, r.error_msg,
       COALESCE(s.fetched_7d, 0) AS fetched_7d, COALESCE(s.pushed_7d, 0) AS pushed_7d,
       COALESCE(s.selected_7d, 0) AS selected_7d, COALESCE(c.total_tokens_7d, 0) AS total_tokens_7d,
       COALESCE(c.total_cost_cny_7d, 0) AS total_cost_cny_7d,
       CASE WHEN COALESCE(s.selected_7d, 0) > 0
            THEN ROUND(COALESCE(c.total_cost_cny_7d, 0) / s.selected_7d, 4) ELSE NULL END AS cost_per_selected_cny
FROM source_registry r
LEFT JOIN sync_7d s ON s.source_id = r.id
LEFT JOIN cost_7d c ON c.source_id = r.id;

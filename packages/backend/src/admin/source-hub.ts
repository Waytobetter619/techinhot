import { z } from "zod";
import { sql } from "../db.ts";

export const sourceHubLists = ["sources", "sync-logs", "costs", "metrics"] as const;
type SourceHubList = typeof sourceHubLists[number];

const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive());
const listQuery = z.object({
  sourceId: positiveInteger.optional(),
  page: positiveInteger.pipe(z.number().max(2_147_483_647)).default(1),
  pageSize: positiveInteger.pipe(z.number().max(100)).default(50),
});

export async function listSourceHub(list: SourceHubList, query: unknown) {
  const { sourceId, page, pageSize } = listQuery.parse(query);
  const filter = (column: "id" | "source_id") => sourceId === undefined ? sql`` : sql`WHERE ${sql(column)} = ${sourceId}`;
  const window = sql`LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  const queries = {
    sources: () => sql`
      SELECT id, name, channel_type, feed_url, site_url, external_feed_id, industry_tag, tier, status,
             poll_interval_min, daily_budget_cny, whitelist_keywords, blacklist_keywords, last_checked_at,
             last_article_at, error_count, error_msg, created_at, updated_at
      FROM source_registry ${filter("id")} ORDER BY id ${window}`,
    "sync-logs": () => sql`
      SELECT id, source_id, run_at, fetched_count, filtered_count, pushed_count, selected_count,
             duration_ms, status, error_detail
      FROM source_sync_logs ${filter("source_id")} ORDER BY run_at DESC, id DESC ${window}`,
    costs: () => sql`
      SELECT id, source_id, article_id, stage, model_name, prompt_tokens, completion_tokens, cost_cny, created_at
      FROM source_cost_ledger ${filter("source_id")} ORDER BY created_at DESC, id DESC ${window}`,
    metrics: () => sql`
      SELECT id, name, channel_type, industry_tag, tier, status, daily_budget_cny, last_checked_at,
             last_article_at, error_msg, fetched_7d, pushed_7d, selected_7d, total_tokens_7d,
             total_cost_cny_7d, cost_per_selected_cny
      FROM v_source_7d_metrics ${filter("id")} ORDER BY id ${window}`,
  };
  const rows = await queries[list]();
  return { rows: rows.slice(0, pageSize), page, pageSize, hasMore: rows.length > pageSize };
}

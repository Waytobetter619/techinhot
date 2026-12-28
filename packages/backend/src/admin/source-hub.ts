import { latentSchema, alphaSchema } from "../sources/references.ts";
import { economyList } from "../research/economy.ts";
import { z } from "zod";
import { sql } from "../db.ts";

export const sourceHubLists = ["references", "sources", "sync-logs", "costs", "metrics", "paper-github", "cross-channel", "canaries", "outcomes", "economy", "sessions"] as const;
type SourceHubList = typeof sourceHubLists[number];

const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive());
const listQuery = z.object({
  sourceId: positiveInteger.optional(),
  channel: z.enum(["latent", "alphaxiv"]).optional(),
  page: positiveInteger.pipe(z.number().max(2_147_483_647)).default(1),
  pageSize: positiveInteger.pipe(z.number().max(100)).default(50),
});

export async function listSourceHub(list: SourceHubList, query: unknown) {
  const { sourceId, page, pageSize, channel } = listQuery.parse(query);
  const filter = (column: "id" | "source_id") => sourceId === undefined ? sql`` : sql`WHERE ${sql(column)} = ${sourceId}`;
  const window = sql`LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  const queries = {
    references: async (): Promise<import("postgres").Row[]> => {
      const rows = await sql`SELECT id, source_id, title, url, published_at,
        raw->'latent' AS latent, raw->'alphaxiv' AS alphaxiv
        FROM articles WHERE (
          (source_id='rss-latent-space' AND raw ? 'latent') OR
          (source_id='arxiv-sanity' AND raw ? 'alphaxiv'))
        ${channel ? sql`AND source_id=${channel==="latent"?"rss-latent-space":"arxiv-sanity"}` : sql``}
        ORDER BY published_at DESC NULLS LAST, id ${window}`;
      return rows.map(r=>{
        const alpha = r.source_id==="arxiv-sanity" ? alphaSchema.safeParse(r.alphaxiv).data : null;
        const latent = r.source_id==="rss-latent-space" ? latentSchema.safeParse(r.latent).data : null;
        return {id:r.id, title:r.title, url:r.url, published_at:r.published_at,
          section:alpha?"alphaxiv":latent?.section ?? "unknown", rank:alpha?.rank ?? null,
          observedAt:alpha?.observedAt ?? null, codeStatus:alpha?.codeStatus ?? null,
          papers:alpha?[alpha.id]:latent?.papers ?? [],
          repositories:alpha?.repository?[alpha.repository]:latent?.repositories ?? []};
      });
    },
    sessions: () => sql`SELECT platform,account,expires_at,observed_at,expires_at>now() AS active FROM partner_session_health ORDER BY expires_at,platform,account ${window}`,
    economy: () => economyList(pageSize + 1,(page - 1) * pageSize),
    outcomes: () => sql`SELECT repo,alert_key,horizon_days,detected_at,assessed_at,status,next_event,lead_hours FROM alert_outcomes ORDER BY assessed_at DESC,repo,alert_key,horizon_days ${window}`,
    canaries: () => sql`SELECT source_id, checked_at, status, sample_count, coverage FROM source_canary_results ORDER BY checked_at DESC, source_id ${window}`,
    "cross-channel": () => sql`
      SELECT * FROM (
        SELECT 'paper/' || paper_id AS alert_key, repo, detected_at, paper_id, paper_title, paper_at,
          commit_sha, commit_at, papers_7d, papers_prior_28d, commits_7d, commits_prior_28d,
          NULL::text AS publication, NULL::text AS patent_title, NULL::text AS patent_date,
          NULL::text AS project_term, NULL::integer AS patents_7d, NULL::integer AS patents_prior_28d, NULL::jsonb AS channels
        FROM paper_github_alerts
        UNION ALL
        SELECT 'patent/' || application, repo, detected_at, paper_id, paper_title, paper_at,
          commit_sha, commit_at, papers_7d, papers_prior_28d, commits_7d, commits_prior_28d,
          publication, patent_title, to_char(patent_date,'YYYY-MM-DD'), project_term, patents_7d, patents_prior_28d, NULL::jsonb
        FROM patent_signal_alerts
        UNION ALL
        SELECT 'official/' || fingerprint, repo, detected_at, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, project_term, NULL, NULL, channels FROM official_signal_alerts
      ) alerts ORDER BY detected_at DESC, repo, alert_key ${window}`,
    "paper-github": () => sql`
      SELECT paper_id, repo, paper_title, paper_at, commit_sha, commit_at, papers_7d, papers_prior_28d,
        commits_7d, commits_prior_28d, detected_at FROM paper_github_alerts
      ${sourceId === undefined ? sql`` : sql`WHERE EXISTS (SELECT 1 FROM source_registry
        WHERE id=${sourceId} AND external_feed_id='arxiv-sanity')`}
      ORDER BY detected_at DESC, paper_id, repo ${window}`,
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
      SELECT * FROM (
        SELECT l.id, l.source_id, l.article_id, l.stage, l.model_name, l.prompt_tokens, l.completion_tokens,
               l.cost_cny, l.created_at, l.cost_cny AS native_amount, 'CNY' AS currency,
               'recorded' AS cost_basis, NULL::text AS attempt_status,
               NOT EXISTS (SELECT 1 FROM source_registry r JOIN sources s ON s.id = r.external_feed_id
                           WHERE r.id = l.source_id AND r.external_feed_id LIKE 'miniflux-%') AS included_in_metrics
        FROM source_cost_ledger l
        UNION ALL
        SELECT id, source_id, article_id, stage, model_name, prompt_tokens, completion_tokens,
               cost_cny, created_at, native_amount, currency, cost_basis, attempt_status, true AS included_in_metrics
        FROM v_source_model_costs
      ) entries ${filter("source_id")} ORDER BY created_at DESC, id DESC ${window}`,
    metrics: () => sql`
      SELECT id, name, channel_type, industry_tag, tier, status, daily_budget_cny, last_checked_at,
             last_article_at, error_msg, fetched_7d, pushed_7d, selected_7d, total_tokens_7d,
             total_cost_cny_7d, cost_per_selected_cny, unpriced_calls_7d
      FROM v_source_7d_metrics ${filter("id")} ORDER BY id ${window}`,
  };
  const rows = await queries[list]();
  if(list==="cross-channel"){
    const [run]=await sql`SELECT finished_at,status,detail->>'coverage' coverage,detail->>'checked' checked,
      detail->>'unavailable' unavailable,detail->>'recentProjects' projects,detail->>'patentProjects' patents
      FROM job_runs WHERE job='signals.paper-github' AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`;
    const checks=await sql`SELECT repo,checked_at,status FROM paper_github_checks ORDER BY checked_at DESC LIMIT 30`;
    return {rows:rows.slice(0,pageSize),page,pageSize,hasMore:rows.length>pageSize,run,checks};
  }
  if(list==="sources"){
    const pool=await sql`WITH charges AS (
      SELECT a.source_id,count(*) AS calls,sum(c.cost) FILTER(WHERE c.cost_basis='actual' AND c.currency='CNY') AS cny,
        count(*) FILTER(WHERE (c.cost_basis='actual' AND c.currency='CNY' AND c.cost IS NOT NULL) IS NOT TRUE) AS unpriced
      FROM receipt_attempts c JOIN receipts r ON r.id=c.receipt_id
      JOIN articles a ON a.id=substring(r.subject FROM '^article:([a-zA-Z0-9_-]+)(?:[@:#]|$)')
      WHERE c.started_at>=now()-interval '7 days' AND c.origin='live' AND c.status<>'pending' AND c.model IS NOT NULL
      GROUP BY a.source_id
    ) SELECT s.id,s.name,s.health,c.calls,c.cny,c.unpriced,s.last_ok_at,s.fail_count,s.cursor#>>'{publisherIndexes,primary}' AS primary_ok,
      coalesce(l.industries,'{}') AS industries,coalesce(l.topics,s.tags) AS topics,
      (SELECT count(*) FROM member_source_packs p WHERE s.id=ANY(p.sources)) AS packs,
      (SELECT max(discovered_at) FROM articles a WHERE a.source_id=s.id AND body_status='ok') AS latest,
      (SELECT min(id) FROM source_registry WHERE external_feed_id=s.id) AS registry
      FROM sources s LEFT JOIN charges c ON c.source_id=s.id LEFT JOIN pool_labels l ON l.source_id=s.id
      WHERE s.enabled AND s.participation_mode='editorial' ORDER BY s.fail_count DESC,s.id`;
    return {rows:rows.slice(0,pageSize),page,pageSize,hasMore:rows.length>pageSize,pool};
  }
  return { rows: rows.slice(0, pageSize), page, pageSize, hasMore: rows.length > pageSize };
}

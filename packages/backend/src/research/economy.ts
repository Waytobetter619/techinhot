import { sql } from "../db.ts";

// Attribute a cross-source duplicate to its first discoverer only. Single-source
// material and tied timestamps cannot establish a measurable lead.
export async function recordSourceEconomy(now=new Date()) {
  const end=new Date(now);end.setUTCHours(0,0,0,0);
  const start=new Date(+end-86400000);
  await sql`WITH dates AS (
    SELECT article_id,source_id,min(discovered_at) AS at FROM article_discoveries
    WHERE article_id IN (SELECT article_id FROM article_discoveries WHERE discovered_at>=${start} AND discovered_at<${end})
      AND discovered_at<${end} GROUP BY article_id,source_id
  ), leads AS (
    SELECT *,row_number() OVER(PARTITION BY article_id ORDER BY at,source_id) AS rank,
      lead(at) OVER(PARTITION BY article_id ORDER BY at,source_id) AS following FROM dates
  ), alpha AS (
    SELECT source_id,count(*) AS count,avg(extract(epoch FROM following-at)/3600) AS hours FROM leads
    WHERE rank=1 AND at>=${start} AND following>at GROUP BY source_id
  ), costs AS (
    SELECT source_id,CASE WHEN count(*) FILTER(WHERE cost_cny IS NULL)=0 THEN sum(cost_cny) END AS amount
    FROM v_source_model_costs WHERE created_at>=${start} AND created_at<${end} GROUP BY source_id
  ), selections AS (
    SELECT coalesce((SELECT d.source_id FROM article_discoveries d WHERE d.article_id=p.article_id
      ORDER BY d.discovered_at,d.source_id LIMIT 1),p.source_id) AS source_id,count(*) AS n FROM publications p
    WHERE p.visibility='public' AND p.selected AND p.visible_after>=${start} AND p.visible_after<${end} GROUP BY 1
  ) INSERT INTO source_economy_days(source_id,day,priced_cny,selected,first_count,mean_lead_hours,over_budget)
    SELECT r.id,${start.toISOString().slice(0,10)},c.amount,coalesce(s.n,0),coalesce(a.count,0),a.hours,
      coalesce(r.daily_budget_cny>0 AND c.amount>r.daily_budget_cny,false)
    FROM source_registry r LEFT JOIN costs c ON c.source_id=r.id LEFT JOIN selections s ON s.source_id=r.external_feed_id
    LEFT JOIN alpha a ON a.source_id=r.external_feed_id
    WHERE r.external_feed_id LIKE 'miniflux-%'
    ON CONFLICT(source_id,day) DO UPDATE SET priced_cny=excluded.priced_cny,selected=excluded.selected,
      first_count=excluded.first_count,mean_lead_hours=excluded.mean_lead_hours,over_budget=excluded.over_budget`;
}

export async function economyList(limit:number,offset:number) {
  return sql`SELECT r.id,r.name,count(*) AS days,sum(d.selected) AS selected,sum(d.first_count) AS first_count,
    sum(d.mean_lead_hours*d.first_count)/nullif(sum(d.first_count),0) AS mean_lead_hours,
    count(*) FILTER(WHERE d.priced_cny IS NULL) AS unpriced_days,
    count(*)=14 AND bool_and(d.over_budget AND d.selected=0) AS reduce
    FROM source_economy_days d JOIN source_registry r ON r.id=d.source_id
    WHERE d.day >= (now() AT TIME ZONE 'UTC')::date-14 AND d.day < (now() AT TIME ZONE 'UTC')::date
    GROUP BY r.id,r.name ORDER BY sum(d.first_count) DESC,r.id LIMIT ${limit} OFFSET ${offset}`;
}

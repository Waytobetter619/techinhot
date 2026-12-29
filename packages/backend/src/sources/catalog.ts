import {sql} from "../db.ts";
import {operations} from "./operations.ts";
import {schemas} from "./queries.ts";

export function operation(kind:string,id:string,feed:string,account=false,partner=false){
  if(partner)return "D08";
  if(kind==="x_search"&&account)return "D07";
  if(kind==="rss"){
    if(/arxiv\.org\/rss|rss\.arxiv\.org/i.test(feed))return "D02";
    if(/github\.com\/[^/]+\/[^/]+\/releases\.atom/i.test(feed))return "D03";
    return /rsshub/i.test(feed)?"D13":"D01";
  }
  if(kind==="external"){
    if(id==="arxiv-sanity")return "Q02";
    if(id.startsWith("miniflux-"))return "D14";
    if(id.includes("trendradar"))return "D15";
    if(id.includes("alphaxiv"))return "D16";
    if(id.includes("techin"))return "Q11";
    return null;
  }
  return ({web_list:"D04",json_list:"D05",mp_account:"D06",x_search:"Q01"} as Record<string,string>)[kind]??null;
}
export async function collectorReport(){
  const rows=await sql`SELECT s.id,s.name,s.kind,s.config->>'feedUrl' AS feed,s.config->>'query' ~* 'from:[a-z0-9_]' AS account,
    (s.config->>'partnerPlatform') IS NOT NULL AS partner,s.interval_minutes,
    s.cursor#>>'{publisherIndexes,primary}' AS primary_ok,s.cursor#>>'{publisherIndexes,matched}' AS fallback,
    s.cursor#>>'{publisherIndexes,google}' AS google,s.cursor#>>'{publisherIndexes,hn}' AS hn,
    f.status,f.found_count,f.new_count,f.started_at,
    (SELECT max(finished_at) FROM fetch_runs WHERE source_id=s.id AND status='ok') AS last_ok,
    a.last_published,a.bodies,a.articles
    FROM sources s LEFT JOIN LATERAL (SELECT * FROM fetch_runs WHERE source_id=s.id ORDER BY started_at DESC LIMIT 1) f ON true
    LEFT JOIN LATERAL (SELECT max(published_at) last_published,count(*) FILTER(WHERE body_status='ok') bodies,count(*) articles
      FROM articles WHERE source_id=s.id AND discovered_at>now()-interval '7 days') a ON true
    WHERE s.enabled AND s.participation_mode='editorial' ORDER BY s.id`;
  const personal=await sql`SELECT coalesce(p.spec->>'operation',CASE w.plan->>'mode' WHEN 'feed' THEN 'D09'
      WHEN 'list' THEN 'D10' WHEN 'page' THEN 'D11' WHEN 'json' THEN 'D12' END) AS operation,
      count(distinct w.id) subscriptions,count(r.watch_id) checks,count(*) FILTER(WHERE r.outcome='fetch_failed') failed,
      coalesce(sum(r.changed),0) changes,max(w.last_ok) last_ok
    FROM member_watches w LEFT JOIN collection_plans p ON p.id::text=w.plan->>'collection'
    LEFT JOIN watch_runs r ON r.watch_id=w.id AND r.checked_at>now()-interval '7 days'
    WHERE w.kind='address' GROUP BY 1`;
  const scripts=await sql`SELECT r.id,r.name,r.channel_type,r.external_feed_id,l.status,l.run_at,l.fetched_count,l.pushed_count,
      v.total_cost_cny_7d,v.unpriced_calls_7d FROM source_registry r
    LEFT JOIN v_source_7d_metrics v ON v.id=r.id
    LEFT JOIN LATERAL (SELECT * FROM source_sync_logs WHERE source_id=r.id ORDER BY run_at DESC LIMIT 1) l ON true
    WHERE r.status IN ('active','error') AND (r.external_feed_id IS NULL OR NOT EXISTS(SELECT 1 FROM sources s WHERE s.id=r.external_feed_id AND (NOT s.enabled OR s.participation_mode<>'editorial')))`;
  const receipts=await sql`SELECT service,purpose,currency,count(*) calls,count(*) FILTER(WHERE status='failed') failures,
    sum(cost) cost,count(*) FILTER(WHERE cost IS NULL) unpriced FROM receipts WHERE created_at>now()-interval '7 days' GROUP BY 1,2,3`;
  return {operations,schemas,personal,scripts,receipts,resources:rows.map(({feed,...s})=>{
    const op=operation(s.kind,s.id,feed??"",s.account,s.partner);
    return {...s,operation:op,binding:op+":"+s.id,auxiliary:s.primary_ok==null?null:"Q09"};
  })};
}

import { sql } from "../db.ts";
import { listedCondition } from "./scope.ts";

// Pool membership never discloses adapter configuration, unpublished titles or private URLs.
export function pool(admin = false) {
  return sql`SELECT s.id,s.name,s.enabled,s.participation_mode,s.kind,s.last_ok_at,s.health,s.interval_minutes,
      coalesce(l.industries,'{}') AS industries,coalesce(l.topics,s.tags) AS topics
    FROM sources s LEFT JOIN pool_labels l ON l.source_id=s.id
    WHERE ${admin} OR (s.enabled AND s.participation_mode='editorial')
    ORDER BY s.enabled DESC,s.name,s.id`;
}

export async function poolSource(url:string) {
  const [source]=await sql<{id:string;name:string}[]>`SELECT id,name FROM sources
    WHERE enabled AND participation_mode='editorial' AND kind IN ('rss','web_list','json_list')
      AND coalesce(config->>'feedUrl',config->>'url')=ANY(${[url,new URL(url).href]}::text[])
    ORDER BY id LIMIT 1`;
  return source;
}

// Trial and ongoing delivery use the exact same predicates. In particular,
// a publisher's general industry labels must not defeat a personal exclusion.
function matchesFilter(){
  return sql`(w.source_filter IS NULL OR (
    (jsonb_array_length(w.source_filter->'include')=0 OR EXISTS (
      SELECT FROM jsonb_array_elements_text(w.source_filter->'include') AS word
      WHERE position(lower(word) in lower(concat_ws(' ',p.title,p.summary)))>0))
    AND NOT EXISTS (
      SELECT FROM jsonb_array_elements_text(w.source_filter->'exclude') AS word
      WHERE position(lower(word) in lower(concat_ws(' ',p.title,p.summary)))>0)
  ))`;
}

export async function poolPreview(source:{id:string;name:string},filter:{include:string[];exclude:string[];assisted:boolean}){
  const rows=await sql`WITH recent AS (
    SELECT p.title,p.url,p.published_at,p.summary,p.timeline_at,p.article_id
    FROM publications p JOIN sources s ON p.source_id=s.id WHERE s.enabled AND s.participation_mode='editorial'
      AND p.source_id=${source.id} AND ${listedCondition(new Date())}
    ORDER BY p.timeline_at DESC,p.article_id LIMIT 100
  ) SELECT p.title,p.url,p.published_at AS published,p.summary AS excerpt,${matchesFilter()} AS hit
    FROM recent p CROSS JOIN (SELECT ${sql.json(filter)}::jsonb AS source_filter) w
    ORDER BY p.timeline_at DESC,p.article_id`;
  const hits=rows.filter(r=>r.hit);
  return {sourceId:source.id,name:source.name,filter,samples:hits.slice(0,3),matched:hits.length,count:rows.length,
    recommendation:"公共信源池",reason:"复用公共池的采集结果，按你的条件分发。",
    clarification:hits.length?undefined:rows.length?"近期内容没有命中，请调整关注词或排除词。":"当前没有已公开的样本，请稍后再试。"};
}

function watchHits(member:string,watch:string|null) {
  // Re-evaluate public entries on every read so withdrawal and embargo take effect immediately.
  return sql`WITH mine AS (
      SELECT id,kind,name,source_id,watch_key,source_filter FROM member_watches
      WHERE member_id=${member} AND (${watch}::uuid IS NULL OR id=${watch})
    ), hits AS (
      SELECT w.id AS watch,w.name,p.url,p.title,p.summary AS excerpt,p.published_at AS published,
        p.timeline_at AS observed,p.revision,s.name AS source,p.channel AS channel,p.tags AS tags
      FROM mine w JOIN publications p ON (w.source_id=p.source_id OR w.kind='topic')
      JOIN sources s ON s.id=p.source_id LEFT JOIN pool_labels l ON l.source_id=s.id
      WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
        AND ${matchesFilter()}
        AND (w.kind='source' OR position(w.watch_key in lower(concat_ws(' ',p.title,p.summary,
          array_to_string(p.tags,' '),array_to_string(l.industries,' '),array_to_string(coalesce(l.topics,s.tags),' '))))>0)
      UNION ALL
      SELECT w.id,w.name,e.url,e.title,e.excerpt,e.published_at,e.observed_at,e.revision,
        w.name,'个人信源',ARRAY[]::text[] FROM mine w JOIN watch_evidence e ON e.watch_id=w.id
      WHERE NOT EXISTS (SELECT 1 FROM watch_evidence newer WHERE newer.watch_id=e.watch_id
        AND newer.url_key=e.url_key AND newer.revision>e.revision)
    )
    SELECT * FROM hits`;
}

export async function stream(member:string,watch:string|null,offset:number,days=0) {
  return sql`SELECT DISTINCT ON (observed,url,watch) * FROM (${watchHits(member,watch)}) h
    WHERE ${days}=0 OR observed >= now()-${days}::int*interval '1 day'
    ORDER BY observed DESC,url,watch LIMIT 51 OFFSET ${offset}`;
}

function publicHits() {
  return sql`SELECT p.article_id, ''::text AS watch,coalesce(l.industries[1],s.tags[1],'全站动态') AS name,
      p.url,p.title,p.summary AS excerpt,p.published_at AS published,
      p.timeline_at AS observed,p.revision,s.name AS source,p.channel AS channel,p.tags AS tags
    FROM publications p JOIN sources s ON s.id=p.source_id LEFT JOIN pool_labels l ON l.source_id=s.id
    WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
  `;
}

export async function publicStream(offset:number) {
  return sql`SELECT * FROM (${publicHits()}) h ORDER BY observed DESC,article_id DESC LIMIT 51 OFFSET ${offset}`;
}

// Identical publication and membership checks for the stream and its full rolling windows.
// Count a URL once even when several watches match it. Never return private data on the site route.
export async function monitorPulse(personal?:{member:string;watch:string|null}){
  const rows=personal?watchHits(personal.member,personal.watch):publicHits();
  const [pulse]=await sql`WITH recent AS (
      SELECT DISTINCT ON (url) url,title,source,tags,observed
      FROM (${rows}) h WHERE observed > now()-interval '7 days' AND observed <= now()
      ORDER BY url,observed DESC,source
    ), hourly AS (
      SELECT 23-floor(extract(epoch FROM now()-observed)/3600)::int AS bucket,count(*)::int AS n
      FROM recent WHERE observed>now()-interval '24 hours' GROUP BY 1
    ) SELECT count(*)::int AS week,count(distinct source)::int AS sources,
      (SELECT array_agg(coalesce(n,0) ORDER BY i) FROM generate_series(0,23) i LEFT JOIN hourly ON i=bucket) AS hours,
      coalesce((SELECT json_agg(json_build_array(source,n)) FROM (
        SELECT source,count(*)::int n FROM recent GROUP BY source ORDER BY n DESC,source LIMIT 6) r),'[]') AS ranking,
      coalesce((SELECT json_agg(json_build_array(tag,n)) FROM (
        SELECT tag,count(distinct url)::int n FROM recent CROSS JOIN LATERAL unnest(tags) tag
        WHERE tag<>'' AND tag !~ '^[a-zA-Z_]+:' GROUP BY tag ORDER BY n DESC,tag LIMIT 6) r),'[]') AS topics,
      coalesce((SELECT json_agg(r) FROM (
        SELECT title,url,observed FROM recent ORDER BY observed DESC,url LIMIT 10) r),'[]') AS latest
      FROM recent`;
  return pulse;
}

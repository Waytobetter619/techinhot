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

function individualHits(member:string,watch:string|null) {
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

// Recheck ownership and visibility on every read. A pack never copies the contents of a watch.
// Explicit articles are always pinned. With no chosen sources, terms search the whole public pool.
function watchHits(member:string,watch:string|null){
  return sql`WITH packs AS (
    SELECT * FROM member_source_packs WHERE member_id=${member} AND (${watch}::uuid IS NULL OR id=${watch})
  ), single AS (${individualHits(member,null)}), bundled AS (
    SELECT b.id AS watch,b.name,p.url,p.title,p.summary AS excerpt,p.published_at AS published,
      p.timeline_at AS observed,p.revision,s.name AS source,p.channel,p.tags,b.terms,
      (p.article_id=ANY(b.articles) OR (b.full_feed AND p.source_id=ANY(b.sources))) AS bypass
    FROM packs b JOIN publications p ON (p.article_id=ANY(b.articles) OR p.source_id=ANY(b.sources)
      OR (cardinality(b.sources)+cardinality(b.watches)=0 AND cardinality(b.terms)>0))
    JOIN sources s ON p.source_id=s.id
    WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
    UNION ALL
    SELECT b.id,b.name,h.url,h.title,h.excerpt,h.published,h.observed,h.revision,h.source,h.channel,h.tags,b.terms,b.full_feed
    FROM packs b JOIN single h ON h.watch=ANY(b.watches)
  )
  SELECT * FROM single WHERE ${watch}::uuid IS NULL OR watch=${watch}
  UNION ALL
  SELECT watch,name,url,title,excerpt,published,observed,revision,source,channel,tags FROM bundled h
    WHERE bypass OR cardinality(terms)=0 OR EXISTS (SELECT FROM unnest(terms) t
      WHERE position(lower(t) in lower(concat_ws(' ',h.title,h.excerpt,array_to_string(h.tags,' '))))>0)`;
}

export async function stream(member:string,watch:string|null,offset:number,days=0) {
  // Index-only leads belong only in an opted-in full feed. Keep them outside watchHits
  // so they cannot contribute to public listings, reports or the personal pulse.
  return sql`SELECT DISTINCT ON (observed,url,watch) * FROM (
    (${watchHits(member,watch)})
    UNION ALL
    SELECT b.id,b.name,p.url,'【标题线索】'||p.title,
      'Google News 与 Hacker News 交叉定位，正文未确认。时间为发现时间，请查看原文。',
      NULL::timestamptz,a.discovered_at,p.revision,s.name,'标题线索',ARRAY[]::text[]
    FROM member_source_packs b JOIN sources s ON s.id=ANY(b.sources)
    JOIN publications p ON p.source_id=s.id JOIN articles a ON a.id=p.article_id AND a.source_id=s.id
    LEFT JOIN analyses an ON an.id=p.analysis_id
    WHERE b.member_id=${member} AND (${watch}::uuid IS NULL OR b.id=${watch}) AND b.full_feed
      AND s.enabled AND s.participation_mode='editorial' AND s.config->>'publisherIndexes'='true'
      AND ((s.id='rss-the-next-platform' AND p.url LIKE 'https://www.nextplatform.com/%')
        OR (s.id='rss-mit-news-ai' AND p.url LIKE 'https://news.mit.edu/%'))
      AND p.visibility='public' AND NOT p.eligible AND NOT p.selected
      AND a.processing_state='analyzed' AND a.body_status='unconfirmed' AND p.published_at IS NULL
      AND coalesce(an.relevance,'unknown')='unknown' AND a.url=p.url
      AND a.raw#>>'{publisherEvidence,original}'=p.url
      AND a.raw#>>'{publisherEvidence,google,url}' LIKE 'https://news.google.com/rss/articles/%'
      AND EXISTS (SELECT FROM jsonb_each(a.raw#>'{publisherEvidence,hn}') link
          WHERE link.value->>'url' LIKE 'https://news.ycombinator.com/item?id=%')
      AND NOT EXISTS (SELECT FROM editorial_overrides o WHERE o.article_id=a.id)
    ) h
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

// The member sees only their own delivery history and currently listed publications.
// A quiet week is a clue to investigate, not proof that any particular article was lost.
export async function sourceReport(member:string){
  const rows=await sql`WITH hits AS (
    SELECT watch,count(DISTINCT url) FILTER(WHERE observed>now()-interval '7 days') AS week,
      count(DISTINCT url) FILTER(WHERE observed<=now()-interval '7 days') AS previous,
      count(DISTINCT source) FILTER(WHERE observed>now()-interval '7 days') AS publishers,
      count(DISTINCT url) FILTER(WHERE observed>now()-interval '7 days' AND length(trim(excerpt))>0) AS described
    FROM (${individualHits(member,null)}) h WHERE observed>now()-interval '14 days' AND observed<=now() GROUP BY watch
  ), runs AS (
    SELECT r.watch_id,count(*) AS attempts,count(*) FILTER(WHERE outcome!='ok') AS failed,
      sum(fetched) AS fetched,sum(matched) AS matched,sum(changed) AS changed,
      (array_agg(outcome ORDER BY checked_at DESC))[1] AS latest
    FROM watch_runs r JOIN member_watches w ON w.id=r.watch_id
    WHERE w.member_id=${member} AND checked_at>now()-interval '7 days' GROUP BY r.watch_id
  ), shared AS (
    SELECT source_id,count(*) AS attempts,count(*) FILTER(WHERE status='failed') AS failed
    FROM fetch_runs WHERE started_at>now()-interval '7 days' AND status IN ('ok','failed')
      AND source_id IN (SELECT source_id FROM member_watches WHERE member_id=${member}) GROUP BY source_id
  )
  SELECT w.id,w.kind,w.name,w.source_id,coalesce(w.last_ok,s.last_ok_at) AS last_ok,w.next_run,
    coalesce(h.week,0) AS week,coalesce(h.previous,0) AS previous,coalesce(h.described,0) AS described,
    coalesce(h.publishers,0) AS publishers,coalesce(r.attempts,f.attempts,0) AS attempts,
    coalesce(r.failed,f.failed,0) AS failed,r.fetched,r.matched,r.changed,
    CASE WHEN w.kind='source' AND s.id IS NULL THEN '公共信源已停用'
      WHEN w.failures>0 AND r.latest='empty' THEN '页面无可读条目，请复查版式'
      WHEN w.failures>0 OR s.health IN ('degraded','failing') THEN '最近采集失败'
      WHEN w.next_run<now()-interval '10 minutes' THEN '调度逾期，可能漏采'
      WHEN s.last_ok_at<now()-greatest(60,3*s.interval_minutes)*interval '1 minute' THEN '公共池更新延迟'
      WHEN h.previous>=3 AND coalesce(h.week,0)=0 THEN '上周有更新，本周中断，疑似漏采'
      WHEN w.kind='topic' AND coalesce(h.week,0)=0 THEN '主题缺口'
      WHEN w.kind='topic' AND h.publishers=1 THEN '仅一个来源'
      WHEN r.fetched>0 AND r.matched=0 THEN '筛选条件未命中'
      WHEN h.week>=3 AND h.described=0 THEN '缺少正文摘要' END AS alert
    FROM member_watches w LEFT JOIN hits h ON h.watch=w.id LEFT JOIN runs r ON r.watch_id=w.id
    LEFT JOIN sources s ON w.source_id=s.id AND s.enabled AND s.participation_mode='editorial'
    LEFT JOIN shared f ON f.source_id=s.id WHERE w.member_id=${member} ORDER BY alert NULLS LAST,w.created_at DESC`;
  const coverage=await sql`WITH visible AS (
    SELECT p.source_id,count(DISTINCT p.url) AS n FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
      AND p.timeline_at>now()-interval '7 days' GROUP BY p.source_id
  ), catalog AS (
    SELECT DISTINCT s.id,tag,coalesce(v.n,0) AS n,EXISTS(SELECT 1 FROM member_watches w
      WHERE w.source_id=s.id AND w.member_id=${member}) AS following
    FROM sources s LEFT JOIN pool_labels l ON l.source_id=s.id LEFT JOIN visible v ON v.source_id=s.id
    CROSS JOIN LATERAL unnest(coalesce(l.industries,'{}')||coalesce(l.topics,s.tags)) tag
    WHERE s.enabled AND s.participation_mode='editorial' AND tag<>''
  ) SELECT tag,count(*) AS total,count(*) FILTER(WHERE n>0) AS active,
    count(*) FILTER(WHERE following) AS subscribed,sum(n)::int AS articles
    FROM catalog GROUP BY tag ORDER BY total DESC,tag`;
  return {rows,coverage};
}

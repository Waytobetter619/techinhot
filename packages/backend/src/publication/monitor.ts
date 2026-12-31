import {Conflict} from "../audit.ts";
import {beijingDate,beijingMidnight,addDays} from "@aihot/contracts/time";
import { sql } from "../db.ts";
import { listedCondition } from "./scope.ts";

// Pool membership never discloses adapter configuration, unpublished titles or private URLs.
export function pool(admin = false) {
  return sql`SELECT s.id,s.name,s.enabled,s.participation_mode,s.kind,s.last_ok_at,s.health,s.interval_minutes,
      (SELECT count(DISTINCT p.url)::int FROM publications p WHERE p.source_id=s.id
        AND p.timeline_at>now()-interval '7 days' AND p.timeline_at<=now() AND ${listedCondition(new Date())}) AS listed_week,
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

export function individualHits(member:string,watch:string|null) {
  // Re-evaluate public entries on every read so withdrawal and embargo take effect immediately.
  return sql`WITH mine AS (
      SELECT id,kind,name,source_id,watch_key,source_filter FROM member_watches
      WHERE member_id=${member} AND (${watch}::uuid IS NULL OR id=${watch})
    ), hits AS (
      SELECT w.id AS watch,w.name,p.url,p.title,p.summary AS excerpt,p.published_at AS published,
        p.timeline_at AS observed,p.revision,s.name AS source,p.channel AS channel,p.tags AS tags,'p:'||p.article_id AS record_key
      FROM mine w JOIN publications p ON (w.source_id=p.source_id OR w.kind='topic')
      JOIN sources s ON s.id=p.source_id LEFT JOIN pool_labels l ON l.source_id=s.id
      WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
        AND ${matchesFilter()}
        AND (w.kind='source' OR position(w.watch_key in lower(concat_ws(' ',p.title,p.summary,
          array_to_string(p.tags,' '),array_to_string(l.industries,' '),array_to_string(coalesce(l.topics,s.tags),' '))))>0)
      UNION ALL
      SELECT w.id,w.name,e.url,e.title,e.excerpt,e.published_at,e.observed_at,e.revision,
        w.name,'个人信源',ARRAY[]::text[],'w:'||w.id::text||':'||e.url_key FROM mine w JOIN watch_evidence e ON e.watch_id=w.id
      WHERE NOT EXISTS (SELECT 1 FROM watch_evidence newer WHERE newer.watch_id=e.watch_id
        AND newer.url_key=e.url_key AND newer.revision>e.revision)
    )
    SELECT * FROM hits`;
}

// Recheck ownership and visibility on every read. A pack never copies the contents of a watch.
// Explicit articles are always pinned. With no chosen sources, terms search the whole public pool.
type Trial={sources:string[];watches:string[];articles:string[];terms:string[];full_feed:boolean;settings?:import("postgres").JSONValue};
export function scoredPacks(member:string,watch:string|null,trial?:Trial){
  const selected=trial?sql`SELECT NULL::uuid AS id,''::text AS name,${sql.json(trial.settings??{})}::jsonb AS settings,${trial.sources}::text[] sources,
    ${trial.watches}::uuid[] watches,${trial.articles}::text[] articles,${trial.terms}::text[] terms,${trial.full_feed}::boolean full_feed`:
    sql`SELECT * FROM member_source_packs WHERE member_id=${member} AND (${watch}::uuid IS NULL OR id=${watch})`;
  return sql`WITH packs AS (${selected}
  ), single AS (${individualHits(member,null)}), bundled AS (
    SELECT b.id AS watch,b.name,p.url,p.title,p.summary AS excerpt,p.published_at AS published,
      p.timeline_at AS observed,p.revision,s.name AS source,p.channel,p.tags,'p:'||p.article_id AS record_key,b.terms,b.settings,p.source_id AS sid,
      p.article_id=ANY(b.articles) AS pinned,
      (p.article_id=ANY(b.articles) OR (b.full_feed AND p.source_id=ANY(b.sources))) AS bypass
    FROM packs b JOIN publications p ON (p.article_id=ANY(b.articles) OR p.source_id=ANY(b.sources)
      OR (cardinality(b.sources)+cardinality(b.watches)=0 AND coalesce(jsonb_array_length(b.settings->'requests'),0)=0 AND cardinality(b.terms)>0))
    JOIN sources s ON p.source_id=s.id
    WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
    UNION ALL
    SELECT b.id,b.name,h.url,h.title,h.excerpt,h.published,h.observed,h.revision,h.source,h.channel,h.tags,h.record_key,b.terms,b.settings,h.watch::text,false,b.full_feed
    FROM packs b JOIN single h ON h.watch=ANY(b.watches)
  ), scoped AS (
    SELECT h.*,coalesce(o->>'mode','inherit') AS mode,
      (CASE WHEN coalesce(o->>'mode','inherit') IN ('inherit','stack') THEN coalesce(settings->'global','[]') ELSE '[]'::jsonb END ||
        CASE WHEN o->>'mode' IN ('stack','independent') THEN o->'rules' ELSE '[]'::jsonb END) AS groups
    FROM bundled h LEFT JOIN LATERAL (SELECT o FROM jsonb_array_elements(h.settings->'overrides') o WHERE o->>'id'=h.sid) cfg ON true
  ), evaluated AS (
    SELECT h.*,coalesce(h.pinned,false) OR h.mode='off' AS skip,
      (h.bypass OR h.mode='independent' OR cardinality(h.terms)=0 OR term.word IS NOT NULL) AS basic,
      term.word,checks.passed,checks.reasons
    FROM scoped h
    LEFT JOIN articles a ON h.groups!='[]'::jsonb AND h.record_key LIKE 'p:%' AND a.id=substr(h.record_key,3)
    LEFT JOIN LATERAL (SELECT t AS word FROM unnest(h.terms) t
      WHERE position(lower(t) in lower(concat_ws(' ',h.title,h.excerpt,array_to_string(h.tags,' '))))>0 LIMIT 1) term ON true
    LEFT JOIN LATERAL (
      SELECT bool_and(ok) AS passed,jsonb_agg(jsonb_build_object('field',g->>'field','mode',g->>'mode',
        'words',g->'words','matched',matched,'ok',ok)) AS reasons
      FROM (
        SELECT g,matched,CASE g->>'mode' WHEN 'exclude' THEN cardinality(matched)=0
          WHEN 'all' THEN cardinality(matched)=jsonb_array_length(g->'words') ELSE cardinality(matched)>0 END AS ok
        FROM jsonb_array_elements(h.groups) g
        CROSS JOIN LATERAL (SELECT ARRAY(SELECT w FROM jsonb_array_elements_text(g->'words') w
          WHERE position(lower(w) in lower(CASE g->>'field'
            WHEN 'title' THEN h.title WHEN 'summary' THEN h.excerpt WHEN 'keywords' THEN array_to_string(h.tags,' ')
            WHEN 'author' THEN a.author WHEN 'body' THEN CASE WHEN a.body_status='ok' THEN a.body_text END END))>0) AS matched) m
      ) groups_checked
    ) checks ON true
  )
  SELECT watch,name,url,title,excerpt,published,observed,revision,source,channel,tags,record_key,
    skip OR (basic AND coalesce(passed,true)) AS accepted,
    jsonb_build_object('pinned',pinned,'mode',mode,'term',CASE WHEN NOT bypass AND mode!='independent' THEN word END,
      'basic',basic,'groups',CASE WHEN NOT skip THEN reasons END) AS reason FROM evaluated`;
}

function watchHits(member:string,watch:string|null){
  return sql`SELECT * FROM (${individualHits(member,watch)}) individual
    UNION ALL SELECT watch,name,url,title,excerpt,published,observed,revision,source,channel,tags,record_key
    FROM (${scoredPacks(member,watch)}) scores WHERE accepted`;
}

// Exact record keys keep private captures separate even when their URLs coincide with public items.
export function materialScope(member:string|undefined,scope:string,pack?:string) {
  if(!member||scope==="public")return sql`s.watch_id IS NULL`;
  if(scope==="all")return sql`true`;
  if(scope==="address")return sql`s.watch_id IS NOT NULL`;
  return sql`s.record_key=ANY(ARRAY(SELECT DISTINCT record_key FROM (${watchHits(member,pack??null)}) owned))`;
}

// Title-only leads are never evidence in reports, structured queries or counters.
function leads(member:string,watch:string|null){
  return sql`
    SELECT b.id,b.name,p.url,'【标题线索】'||p.title,
      'Google News 与 Hacker News 交叉定位，正文未确认。时间为发现时间，请查看原文。',
      NULL::timestamptz,a.discovered_at AS observed,p.revision,s.name,'标题线索',ARRAY[]::text[],'lead'::text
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
  `;
}
export async function stream(member:string,watch:string|null,offset:number,days=0) {
  return sql`SELECT DISTINCT ON (observed,url) * FROM (
    SELECT watch,name,url,title,excerpt,published,observed,revision,source,channel,tags,level FROM (
    SELECT h.*,row_number() OVER (PARTITION BY CASE WHEN url ~ '^https?://arxiv[.]org/(abs|pdf)/'
      THEN regexp_replace(regexp_replace(url,'^https?://arxiv[.]org/(abs|pdf)/',''),'((v[0-9]+)?([.]pdf)?)([?#].*)?$','')
      ELSE url END, CASE WHEN url ~ '^https?://arxiv[.]org/(abs|pdf)/' THEN NULL ELSE observed END
      ORDER BY observed DESC,revision DESC,watch) AS canonical_rank FROM (
    SELECT h.watch,h.name,h.url,h.title,h.excerpt,h.published,h.observed,h.revision,h.source,h.channel,h.tags,
      CASE WHEN h.record_key LIKE 'w:%' THEN 'capture' WHEN a.body_status='ok' THEN 'body' ELSE 'summary' END AS level
      FROM (${watchHits(member,watch)}) h LEFT JOIN articles a ON a.id=substr(h.record_key,3) AND h.record_key LIKE 'p:%'
    UNION ALL SELECT * FROM (${leads(member,watch)}) l
    ) h
    WHERE ${days}=0 OR observed >= now()-${days}::int*interval '1 day'
    ) ranked WHERE canonical_rank=1
    ) visible ORDER BY observed DESC,url,watch LIMIT 51 OFFSET ${offset}`;
}

function publicHits() {
  return sql`SELECT p.article_id,CASE WHEN (SELECT body_status FROM articles WHERE id=p.article_id)='ok' THEN 'body' ELSE 'summary' END AS level, ''::text AS watch,coalesce(l.industries[1],s.tags[1],'全站动态') AS name,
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
    ), labeled AS (
      SELECT *,lower(substring(url FROM '(?i)^https?://github[.]com/([a-z0-9-]+/[a-z0-9_.-]+)/(?:releases|commit|commits)/')) AS repo
      FROM recent
    ), classified AS (
      SELECT *,CASE WHEN repo IS NULL THEN NULL
        WHEN url ~* '/releases/tag/v?[0-9]+[.][0-9]+([.][0-9]+)?([?#].*)?$' THEN '数字版本标签'
        WHEN url ~* '/(commits?/|releases/tag/(trunk|nightly|main)(/|%2f|-))' THEN '开发提交'
        ELSE '其他发布' END AS kind FROM labeled
    ), ranked AS (
      SELECT *,row_number() OVER(PARTITION BY repo,CASE WHEN repo IS NULL THEN source END ORDER BY observed DESC,url) AS pos,
        count(*) OVER(PARTITION BY repo,CASE WHEN repo IS NULL THEN source END) AS volume FROM classified
    ) SELECT ${personal?sql`(SELECT count(distinct url)::int FROM (${leads(personal.member,personal.watch)}) l WHERE observed>now()-interval '7 days')`:sql`0`} AS leads,
      count(*)::int AS week,count(distinct source)::int AS sources,
      (SELECT array_agg(coalesce(n,0) ORDER BY i) FROM generate_series(0,23) i LEFT JOIN hourly ON i=bucket) AS hours,
      coalesce((SELECT json_agg(json_build_array(source,n)) FROM (
        SELECT source,count(*)::int n FROM recent GROUP BY source ORDER BY n DESC,source LIMIT 6) r),'[]') AS ranking,
      coalesce((SELECT json_agg(json_build_array(tag,n)) FROM (
        SELECT tag,count(distinct url)::int n FROM recent CROSS JOIN LATERAL unnest(tags) tag
        WHERE tag<>'' AND tag !~ '^[a-zA-Z_]+:' GROUP BY tag ORDER BY n DESC,tag LIMIT 6) r),'[]') AS topics,
      coalesce((SELECT json_agg(r) FROM (
        SELECT title,url,observed,source,volume,repo,kind,
          CASE WHEN repo IS NOT NULL THEN
            (SELECT json_agg(json_build_object('title',x.title,'url',x.url,'kind',x.kind,'observed',x.observed)
              ORDER BY x.pos) FROM ranked x WHERE x.repo=t.repo AND x.pos<=10) END AS updates
        FROM ranked t WHERE pos=1 ORDER BY observed DESC,url LIMIT 10) r),'[]') AS latest
      FROM recent`;
  return pulse;
}

// The member sees only their own delivery history and currently listed publications.
// A quiet week is a clue to investigate, not proof that any particular article was lost.
export async function sourceReport(member:string){
  const rows=await sql`WITH membership AS (
    SELECT unnest(sources) AS source_id,name,id FROM member_source_packs WHERE member_id=${member}
  ), owned AS (
    SELECT id::text,kind,name,source_id,last_ok,next_run,failures,created_at FROM member_watches WHERE member_id=${member}
    UNION ALL
    SELECT DISTINCT 'pool:'||s.id,'source',s.name,s.id,NULL::timestamptz,NULL::timestamptz,0,NULL::timestamptz FROM membership m JOIN sources s ON s.id=m.source_id
    WHERE NOT EXISTS (SELECT FROM member_watches w WHERE w.member_id=${member} AND w.source_id=s.id)
  ), delivery AS (
    SELECT watch::text AS watch,url,observed,source,excerpt FROM (${individualHits(member,null)}) i
    UNION ALL
    SELECT o.id,h.url,h.observed,h.source,h.excerpt FROM (${watchHits(member,null)}) h
      JOIN membership m ON h.watch=m.id JOIN publications p ON h.record_key='p:'||p.article_id AND p.source_id=m.source_id
      JOIN owned o ON o.id='pool:'||p.source_id
  ), hits AS (
    SELECT watch,max(observed) AS last_hit,count(DISTINCT url) FILTER(WHERE observed>now()-interval '7 days') AS week,
      count(DISTINCT url) FILTER(WHERE observed<=now()-interval '7 days') AS previous,
      count(DISTINCT source) FILTER(WHERE observed>now()-interval '7 days') AS publishers,
      count(DISTINCT url) FILTER(WHERE observed>now()-interval '7 days' AND length(trim(excerpt))>0) AS described
    FROM delivery h WHERE observed>now()-interval '14 days' AND observed<=now() GROUP BY watch
  ), runs AS (
    SELECT r.watch_id,count(*) AS attempts,count(*) FILTER(WHERE outcome!='ok') AS failed,
      sum(fetched) AS fetched,sum(matched) AS matched,sum(changed) AS changed,
      (array_agg(outcome ORDER BY checked_at DESC))[1] AS latest
    FROM watch_runs r JOIN member_watches w ON w.id=r.watch_id
    WHERE w.member_id=${member} AND checked_at>now()-interval '7 days' GROUP BY r.watch_id
  ), shared AS (
    SELECT source_id,sum(found_count) AS found,sum(new_count) AS created,count(*) AS attempts,count(*) FILTER(WHERE status='failed') AS failed
    FROM fetch_runs WHERE started_at>now()-interval '7 days' AND status IN ('ok','failed')
      AND source_id IN (SELECT source_id FROM owned) GROUP BY source_id
  )
  SELECT w.id,w.kind,w.name,w.source_id,f.found,f.created,flow.urls,flow.extracted,flow.visible,flow.latest_url,flow.latest_title,h.last_hit,s.cursor#>>'{publisherIndexes,primary}' AS primary_ok,
    ARRAY(SELECT name FROM member_source_packs WHERE member_id=${member} AND
      (w.source_id=ANY(sources) OR w.id=ANY(watches::text[])) ORDER BY name) packs,coalesce(w.last_ok,s.last_ok_at) AS last_ok,w.next_run,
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
    FROM owned w LEFT JOIN hits h ON h.watch=w.id LEFT JOIN runs r ON r.watch_id::text=w.id
    LEFT JOIN sources s ON w.source_id=s.id AND s.enabled AND s.participation_mode='editorial'
    LEFT JOIN shared f ON f.source_id=s.id
    LEFT JOIN LATERAL (
      SELECT count(distinct p.url) AS urls,count(distinct p.url) FILTER(WHERE a.body_status='ok') AS extracted,
        count(distinct p.url) FILTER(WHERE ${listedCondition(new Date())}) AS visible,
        (array_agg(p.url ORDER BY p.timeline_at DESC,p.article_id) FILTER(WHERE a.body_status='ok' AND ${listedCondition(new Date())}))[1] AS latest_url,
        (array_agg(p.title ORDER BY p.timeline_at DESC,p.article_id) FILTER(WHERE a.body_status='ok' AND ${listedCondition(new Date())}))[1] AS latest_title
      FROM publications p JOIN articles a ON a.id=p.article_id WHERE p.source_id=s.id AND p.timeline_at>now()-interval '7 days'
    ) flow ON true ORDER BY alert NULLS LAST,w.created_at DESC`;
  const coverage=await sql`WITH visible AS (
    SELECT p.source_id,count(DISTINCT p.url) AS n FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
      AND p.timeline_at>now()-interval '7 days' GROUP BY p.source_id
  ), catalog AS (
    SELECT DISTINCT s.id,tag,coalesce(v.n,0) AS n,EXISTS(SELECT 1 FROM member_watches w
      WHERE w.source_id=s.id AND w.member_id=${member} UNION ALL SELECT 1 FROM member_source_packs WHERE member_id=${member} AND s.id=ANY(sources)) AS following
    FROM sources s LEFT JOIN pool_labels l ON l.source_id=s.id LEFT JOIN visible v ON v.source_id=s.id
    CROSS JOIN LATERAL unnest(coalesce(l.industries,'{}')||coalesce(l.topics,s.tags)) tag
    WHERE s.enabled AND s.participation_mode='editorial' AND tag<>''
  ) SELECT tag,count(*) AS total,count(*) FILTER(WHERE n>0) AS active,
    count(*) FILTER(WHERE following) AS subscribed,sum(n)::int AS articles
    FROM catalog GROUP BY tag ORDER BY total DESC,tag`;
  return {rows,coverage};
}

// Same predicate as delivery, with a transient pack. No subscriptions, fetches or model calls.
export async function trialPack(member:string,p:Trial){
  const [result]=await sql`WITH scored AS (
    SELECT DISTINCT ON(url) url,title,observed,accepted AS ok,reason FROM (${scoredPacks(member,null,p)}) h
    WHERE observed>now()-interval '7 days' ORDER BY url,accepted DESC,observed DESC,record_key
  )
  SELECT count(*)::int total,count(*) FILTER(WHERE ok)::int hits,
    (SELECT json_agg(r) FROM (SELECT * FROM scored WHERE NOT ok ORDER BY observed DESC LIMIT 20) r) excluded,
    (SELECT json_agg(r) FROM (SELECT * FROM scored WHERE ok ORDER BY observed DESC LIMIT 20) r) examples FROM scored`;
  return result;
}

export async function packBrief(member:string,id:string,day?:string){
  const [pack]=await sql`SELECT name,version,${day??beijingDate(new Date())}::text AS day
    FROM member_source_packs WHERE id=${id} AND member_id=${member}`;
  if(!pack)return null;
  const items=await sql`WITH selected AS (
    SELECT DISTINCT ON(h.url) h.*,coalesce('commit:'||nullif(a.raw#>>'{githubRelease,commit}',''),
      'fact:'||p.fact_id::text,h.url) AS event,
      CASE WHEN h.record_key LIKE 'w:%' THEN '个人采集' WHEN a.body_status='ok' THEN '已提取正文' ELSE '仅摘要' END AS level
    FROM (${watchHits(member,id)}) h LEFT JOIN publications p ON p.article_id=substr(h.record_key,3) AND h.record_key LIKE 'p:%'
    LEFT JOIN articles a ON a.id=p.article_id
    WHERE h.observed>=${beijingMidnight(pack.day)} AND h.observed<${beijingMidnight(addDays(pack.day,1))}
    ORDER BY h.url,h.observed DESC,h.record_key
  ) SELECT max(observed) AS at,json_agg(json_build_object('key',md5(record_key||':'||revision::text||':'||url),'source',source,'url',url,'title',title,'excerpt',excerpt,
    'level',level,'revision',revision,'published',published) ORDER BY observed DESC,url) AS refs
    FROM selected GROUP BY event ORDER BY max(observed) DESC,event`;
  const notes=await sql`SELECT version,pack_version,body,citations,saved_at FROM pack_notes
    WHERE member_id=${member} AND pack_id=${id} AND day=${pack.day} ORDER BY version DESC LIMIT 30`;
  return {...pack,items,notes};
}

// Store only reference fingerprints. Resolve links against the current edition on every read.
export async function savePackNote(member:string,id:string,n:{day:string;body:string;version:number;packVersion:number;citations:string[]}){
  const live=await packBrief(member,id,n.day);
  if(!live)return null;
  const available=new Set(live.items.flatMap(g=>g.refs.map((r:{key:string})=>r.key)));
  if(n.citations.some(k=>!available.has(k)))throw new Conflict("引用已变化，请刷新后重新选择");
  return sql.begin(async tx=>{
    const [pack]=await tx`SELECT version FROM member_source_packs WHERE member_id=${member} AND id=${id} FOR UPDATE`;
    if(!pack||pack.version!==n.packVersion)throw new Conflict("信源包已变更，请先刷新");
    const [last]=await tx`SELECT version FROM pack_notes WHERE member_id=${member} AND pack_id=${id}
      AND day=${n.day} ORDER BY version DESC LIMIT 1`;
    if((last?.version??0)!==n.version)throw new Conflict("笔记已有新版本，请保留草稿并刷新");
    return (await tx`INSERT INTO pack_notes(member_id,pack_id,day,version,pack_version,body,citations)
      VALUES(${member},${id},${n.day},${n.version+1},${pack.version},${n.body},${n.citations}::text[])
      RETURNING version,pack_version,saved_at,body,citations`)[0];
  });
}

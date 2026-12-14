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

export async function poolPreview(url:string) {
  const [source] = await sql`SELECT id,name FROM sources WHERE enabled AND participation_mode='editorial'
    AND kind IN ('rss','web_list') AND coalesce(config->>'feedUrl',config->>'url')=${url} ORDER BY id LIMIT 1`;
  if (!source) return null;
  const samples = await sql`SELECT p.title,p.url,p.published_at AS published,p.summary AS excerpt
    FROM publications p WHERE p.source_id=${source.id} AND ${listedCondition(new Date())}
    ORDER BY p.timeline_at DESC,p.article_id LIMIT 3`;
  if (!samples.length) return null;
  return {sourceId:source.id as string,name:source.name as string,samples,matched:samples.length,count:samples.length};
}

export async function stream(member:string,watch:string|null,offset:number) {
  // Re-evaluate public entries on every read so withdrawal and embargo take effect immediately.
  return sql`WITH mine AS (
      SELECT id,kind,name,source_id,watch_key FROM member_watches
      WHERE member_id=${member} AND (${watch}::uuid IS NULL OR id=${watch})
    ), hits AS (
      SELECT w.id AS watch,w.name,p.url,p.title,p.summary AS excerpt,p.published_at AS published,
        p.timeline_at AS observed,p.revision,s.name AS source,p.channel AS channel,p.tags AS tags
      FROM mine w JOIN publications p ON (w.source_id=p.source_id OR w.kind='topic')
      JOIN sources s ON s.id=p.source_id LEFT JOIN pool_labels l ON l.source_id=s.id
      WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
        AND (w.kind='source' OR position(w.watch_key in lower(concat_ws(' ',p.title,p.summary,
          array_to_string(p.tags,' '),array_to_string(l.industries,' '),array_to_string(coalesce(l.topics,s.tags),' '))))>0)
      UNION ALL
      SELECT w.id,w.name,e.url,e.title,e.excerpt,e.published_at,e.observed_at,e.revision,
        w.name,'个人信源',ARRAY[]::text[] FROM mine w JOIN watch_evidence e ON e.watch_id=w.id
      WHERE NOT EXISTS (SELECT 1 FROM watch_evidence newer WHERE newer.watch_id=e.watch_id
        AND newer.url_key=e.url_key AND newer.revision>e.revision)
    )
    SELECT DISTINCT ON (observed,url,watch) * FROM hits
    ORDER BY observed DESC,url,watch LIMIT 51 OFFSET ${offset}`;
}

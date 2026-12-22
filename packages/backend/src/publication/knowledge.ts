import { sql } from "../db.ts";
import { listedCondition } from "./scope.ts";

export type PublicItem = {
  article_id:string; title:string; summary:string; source:string; source_id:string;
  url:string; published:Date; tags:string[]; channel:string; digest:string;
};

// Only the fields allowed in an off-site citation. The content fingerprint also
// catches corrections to labels, the source name and URL without a new revision.
export function publicKnowledge(now=new Date()) {
  return sql`SELECT k.*,md5(to_jsonb(k)::text) AS digest FROM (
    SELECT p.article_id,p.title,coalesce(p.summary,'') AS summary,p.url,p.tags,p.channel,
      s.id AS source_id,s.name AS source,coalesce(p.published_at,p.timeline_at) AS published
    FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(now)}
      AND p.url ~* '^https?://[^/@[:space:]]+(/|$)'
  ) k`;
}

export function recentKnowledge() {
  return sql<PublicItem[]>`SELECT * FROM (${publicKnowledge()}) docs
    WHERE published >= now()-interval '90 days' ORDER BY published DESC,article_id LIMIT 3000`;
}

export type Doc={source_id:string;article_id:string;title:string;summary:string;tags:string[];
  entities:{key:string;name:string;aliases:string[]}[]};
export function sourceHistory(industryVersion:string){
  return sql<Doc[]>`WITH latest AS (
    SELECT DISTINCT ON (source_id,url) * FROM (${publicKnowledge()}) k
    WHERE published BETWEEN now()-interval '90 days' AND now()
    ORDER BY source_id,url,published DESC,article_id
  ), sample AS (
    SELECT *,row_number() OVER (PARTITION BY source_id ORDER BY published DESC,article_id) AS rn FROM latest
  ) SELECT s.source_id,s.article_id,s.title,s.summary,s.tags,
    coalesce((SELECT json_agg(json_build_object('key',e.entity_key,'name',e.name,'aliases',e.aliases))
      FROM industry_documents d JOIN industry_entities e USING(record_key)
      WHERE d.record_key='p:'||s.article_id AND d.article_id=s.article_id AND d.digest=s.digest
        AND d.extractor=${industryVersion} AND d.revision=p.revision),'[]') AS entities
    FROM sample s JOIN publications p USING(article_id) WHERE s.rn<=100 ORDER BY s.rn,s.source_id`;
}

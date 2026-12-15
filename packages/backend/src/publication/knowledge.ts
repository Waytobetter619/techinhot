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

import { sql } from "../db.ts";
import { publicKnowledge } from "./knowledge.ts";

// The worker uses the entire eligible set. Account reads always supply a member
// and re-evaluate both ownership and the current evidence version.
export function industryInputs(member?:string) {
  return sql`SELECT 'p:'||s.article_id AS record_key,s.article_id,NULL::uuid AS watch_id,NULL::text AS url_key,
      p.revision,s.digest,s.title,s.summary,s.url,s.source,p.published_at,s.published AS observed
    FROM (${publicKnowledge()}) s JOIN publications p USING(article_id)
    UNION ALL
    SELECT 'w:'||w.id::text||':'||e.url_key,NULL::text,w.id,e.url_key,e.revision,e.digest,e.title,e.excerpt,
      e.url,w.name,e.published_at,e.observed_at
    FROM member_watches w JOIN team_members m ON m.id=w.member_id JOIN watch_evidence e ON e.watch_id=w.id
    WHERE w.kind='address' AND m.revoked_at IS NULL AND ${member?sql`w.member_id=${member}`:sql`true`}
      AND NOT EXISTS(SELECT FROM watch_evidence newer WHERE newer.watch_id=w.id AND newer.url_key=e.url_key
        AND newer.revision>e.revision)`;
}

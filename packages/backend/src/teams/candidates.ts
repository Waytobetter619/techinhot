import {sql,type Db} from "../db.ts";
import {Conflict} from "../audit.ts";
import {enqueue,QUEUES} from "../jobs/queue.ts";

type Idea={id?:string;name:string;reason:string;query?:string};
export async function remember(member:string,topic:string,assisted:boolean,ideas:Idea[]){
  if(!ideas.length)return;
  const rows=ideas.map(i=>({key:i.id?"source:"+i.id:"lead:"+i.name.toLowerCase(),source:i.id??null,
    name:i.name,reason:i.reason,term:i.query??topic}));
  await sql`INSERT INTO source_candidates(member_id,fingerprint,source_id,name,reason,topic,search_term,assisted)
    SELECT ${member},key,source,name,reason,${topic},term,${assisted}
    FROM jsonb_to_recordset(${sql.json(rows)}::jsonb) i(key text,source text,name text,reason text,term text)
    ON CONFLICT(member_id,fingerprint) DO NOTHING`;
}

export async function inbox(member:string){
  const candidates=await sql`SELECT c.id,c.name,c.source_id,c.reason,c.topic,c.search_term,c.assisted,
    c.decision,c.verified_url,c.reviewed_at,c.created_at FROM source_candidates c
    LEFT JOIN sources s ON s.id=c.source_id WHERE c.member_id=${member}
    AND (c.source_id IS NULL OR (s.enabled AND s.participation_mode='editorial'))
    ORDER BY (c.decision='pending') DESC,c.created_at DESC`;
  const topics=await sql`SELECT w.id,w.name,d.next_run FROM member_watches w
    LEFT JOIN discovery_topics d ON d.watch_id=w.id WHERE w.member_id=${member} AND w.kind='topic'
    ORDER BY w.created_at DESC`;
  const terms=await sql`SELECT DISTINCT term FROM member_source_packs p CROSS JOIN LATERAL unnest(p.terms) term
    WHERE member_id=${member} AND length(term)>=2 AND NOT EXISTS(SELECT FROM member_watches w
      WHERE w.member_id=p.member_id AND w.kind='topic' AND w.watch_key=lower(term)) ORDER BY term`;
  return {candidates,topics,packTerms:terms.map(t=>t.term)};
}

// Review never creates a subscription, queues a fetch or calls a provider.
// Bind the exact pool id or user-supplied address to a dated decision.
export async function decide(member:string,id:string,review:{decision:"rejected"}|
  {decision:"approved";confirmed:true;sourceId?:string;url?:string}) {
  const url=review.decision==="approved"&&review.url?new URL(review.url).href:null;
  const source=review.decision==="approved"?review.sourceId??null:null;
  const [result]=await sql`UPDATE source_candidates SET decision=${review.decision},reviewed_at=now(),verified_url=${url}
    WHERE id=${id} AND member_id=${member} AND decision!='approved'
      AND (${review.decision}='rejected' OR (source_id IS NOT DISTINCT FROM ${source}::text
        AND (source_id IS NULL)=${!!url}))
    RETURNING id,decision,verified_url`;
  if(!result)throw new Conflict("请重新核对候选记录及对应地址");
  return result;
}

export async function requireVerified(db:Db,member:string,id:string,url:string){
  const [row]=await db`SELECT 1 FROM source_candidates WHERE member_id=${member} AND id=${id}
    AND decision='approved' AND verified_url=${new URL(url).href} FOR SHARE`;
  if(!row)throw new Conflict("请先人工核验此候选的准确网址");
}

export async function scheduleDiscovery(){
  const due=await sql`SELECT w.id,w.member_id,m.team_id,w.name FROM discovery_topics d
    JOIN member_watches w ON d.watch_id=w.id JOIN team_members m ON m.id=w.member_id
    WHERE d.next_run<=now() AND w.kind='topic' AND m.role='editor' AND m.revoked_at IS NULL
    ORDER BY d.next_run LIMIT 20`;
  for(const w of due)await sql.begin(async tx=>{
    const [claimed]=await tx`SELECT 1 FROM discovery_topics WHERE watch_id=${w.id} AND next_run<=now()
      FOR UPDATE SKIP LOCKED`;
    if(!claimed)return;
    const job=await enqueue(QUEUES.investigate,{kind:"suggest",member:w.member_id,team:w.team_id,
      query:w.name,topicId:w.id},{singletonKey:w.member_id},tx);
    if(job)await tx`UPDATE discovery_topics SET next_run=now()+interval '1 day' WHERE watch_id=${w.id}`;
  });
}

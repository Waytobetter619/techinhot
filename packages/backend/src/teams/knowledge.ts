import { z } from "zod";
import { Conflict } from "../audit.ts";
import { sql, type Tx } from "../db.ts";
import { recentKnowledge } from "../publication/knowledge.ts";
import { buildGraph } from "./graph.ts";
import type { TeamMember } from "./workspace.ts";

async function latest(team:string,db:Tx|typeof sql) {
  return db`SELECT DISTINCT ON(subject) subject,id,version,decision,reviewed_at,created_at
    FROM knowledge_assessments WHERE team_id=${team} ORDER BY subject,id DESC`;
}

// Keep the past evidence identifiers and decisions, never a cached copy of a
// withdrawn quotation. A disappearance is itself a revision, even on re-entry.
// All teams see the same public evidence. Compute it once per tick, and
// keep decisions and version history separate for each active team.
export async function assessTeams() {
  if(process.env.COLLECT_ENABLED!=="true")return;
  const teams=await sql`SELECT DISTINCT team_id FROM team_members WHERE revoked_at IS NULL ORDER BY team_id`;
  if(!teams.length)return;
  const graph=buildGraph(await recentKnowledge());
  for(const {team_id} of teams)await assess(team_id,graph);
  return {teams:teams.length,signals:graph.length};
}

async function assess(team:string,graph:ReturnType<typeof buildGraph>) {
  await sql.begin(async tx=>{
    const prior=new Map((await latest(team,tx)).map(a=>[a.subject,a.version]));
    for(const node of graph) {
      if(prior.get(node.name)!==node.version) {
        const evidence=node.docs.map(d=>({id:d.id,digest:d.digest,links:d.related,relation:d.relation,action:d.action,qualifier:d.qualifier}));
        await tx`INSERT INTO knowledge_assessments(team_id,subject,version,finding,evidence)
          VALUES(${team},${node.name},${node.version},${node.finding},${tx.json(evidence)})`;
      }
      prior.delete(node.name);
    }
    for(const [name,version] of prior)if(version)
      await tx`INSERT INTO knowledge_assessments(team_id,subject,version,finding,evidence)
        VALUES(${team},${name},'','当前有效证据不足','[]')`;
  });
}

export async function dashboard(team:string) {
  const [rows,history,counts]=await Promise.all([recentKnowledge(),sql`SELECT * FROM (
      SELECT subject,id,version,decision,reviewed_at,created_at,evidence,jsonb_array_length(evidence) AS count,
        row_number() OVER (PARTITION BY subject ORDER BY id DESC) AS rank
      FROM knowledge_assessments WHERE team_id=${team}
    ) h WHERE rank<=4 ORDER BY id DESC`,
    sql`SELECT e.state,count(*) AS n,max(e.updated_at) AS updated,min(e.due_at) AS due,
      count(*) FILTER(WHERE e.article_id LIKE 'arxiv:%') AS papers,
      count(*) FILTER(WHERE e.article_id LIKE 'github:%') AS repos,
      count(*) FILTER(WHERE s.site_fulltext AND s.syndicate_fulltext AND a.body_status='ok' AND nullif(a.body_text,'') IS NOT NULL) AS full
      FROM knowledge_exports e LEFT JOIN articles a ON a.id=e.article_id LEFT JOIN sources s ON s.id=a.source_id
      WHERE e.team_id=${team} GROUP BY e.state`]);
  const nodes=buildGraph(rows).map(node=>{
    const revisions=history.filter(h=>h.subject===node.name);
    const active=revisions[0]?.version===node.version?revisions.shift():null;
    const before=new Map<string,string>((revisions[0]?.evidence??[]).map((d:{id:string;digest:string})=>[d.id,d.digest]));
    const ids=new Set(node.docs.map(d=>d.id));
    const removed=[...before.keys()].filter(id=>!ids.has(id)).length;
    return {...node,id:active?.id??null,decision:active?.decision??null,removed,
      history:revisions.map(({id,count,created_at,decision})=>({id,count,created_at,decision})),
      docs:node.docs.map(({digest,sourceId,...doc})=>({...doc,change:!revisions.length||before.get(doc.id)===digest?
        null:before.has(doc.id)?"修订":"新增"}))};
  });
  return {counts,nodes,analyzed:rows.length};
}

export const reviewInput=z.object({id:z.number().int().positive(),decision:z.enum(["确认","误报","跟进"])});
export async function review(member:TeamMember,input:z.infer<typeof reviewInput>) {
  const active=await latest(member.team_id,sql);
  const row=active.find(a=>a.id===input.id);
  if(!row)return null;
  const graph=buildGraph(await recentKnowledge());
  if(!graph.some(n=>n.name===row.subject&&n.version===row.version))throw new Conflict("证据已变化，请刷新后再研判");
  const [updated]=await sql`UPDATE knowledge_assessments a SET decision=${input.decision},
      reviewer=${member.id},reviewed_at=now()
    WHERE team_id=${member.team_id} AND id=${input.id} AND decision IS NOT DISTINCT FROM ${row.decision}
      AND NOT EXISTS (SELECT 1 FROM knowledge_assessments b WHERE b.team_id=a.team_id AND b.subject=a.subject AND b.id>a.id)
    RETURNING id,decision`;
  if(!updated)throw new Conflict("研判已更新，请刷新后重试");
  return updated;
}

import {z} from "zod";
import {sql} from "../db.ts";
import {audit,Conflict} from "../audit.ts";
import {publicKnowledge} from "../publication/knowledge.ts";
import {maturity,type Finding,type inspectSnapshot} from "./project-assessment.ts";

export const target=z.object({origin:z.string().max(180).regex(/^trace\/[\w-]+\.\d{4}\.\d{4,5}\.[a-f0-9]{32}$/),
  repo:z.string().max(140).regex(/^[\w-]+\/[\w.-]+$/i)});
export const command=target.extend({confirmed:z.literal(true),auto:z.boolean()}).strict();
export const reviewInput=target.extend({key:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(["accepted","rejected"]),
  revision:z.string().min(1).max(50),confirmed:z.literal(true)}).strict();

export type Assessment={snapshot:Awaited<ReturnType<typeof inspectSnapshot>>;findings:Finding[];
  scanned:number;shortlisted:number;assisted:boolean;model:string|null;policy:string};
export type Stored={origin:string;repo:string;commit_sha:string;result:Assessment;updated_at:Date;auto_refresh:boolean};
export const revision=(r:Stored)=>r.updated_at.toISOString();

export async function reviewFinding(input:z.infer<typeof reviewInput>,actor:string){
  const {origin,repo,key,decision}=input;
  return sql.begin(async tx=>{
    const [row]=await tx<Stored[]>`SELECT * FROM project_assessments WHERE origin=${origin} AND repo=${repo} FOR UPDATE`;
    if(!row||revision(row)!==input.revision)throw new Conflict("研判已更新，请刷新后再核实。");
    const finding=row.result.findings.find(f=>f.key===key);
    if(!finding)throw new Conflict("未找到当前关联。");
    const [live]=await tx`SELECT 1 FROM (${publicKnowledge()}) p JOIN articles a ON p.article_id=a.id
      WHERE p.article_id=${finding.id} AND p.digest||':'||a.revision::text=${finding.digest}`;
    if(!live)throw new Conflict("证据已修订或下架。");
    const before=finding.decision;
    finding.decision=decision;
    await tx`UPDATE project_assessments SET result=${tx.json(row.result)},updated_at=now()
      WHERE origin=${origin} AND repo=${repo}`;
    await audit(actor,"research.review-semantic",origin,null,{decision:before},{repo,key,decision},{db:tx});
    return {ok:true};
  });
}

// Membership and article revisions are checked again for every read, including report creation.
export async function projectViews(origins:string[],visible:boolean){
  const views=new Map<string,ReturnType<typeof present>>();
  if(!origins.length)return views;
  const rows=await sql<Stored[]>`SELECT * FROM project_assessments WHERE origin=ANY(${origins}::text[])`;
  if(!rows.length)return views;
  const ids=rows.flatMap(r=>r.result.findings.map(f=>f.id));
  const docs=await sql`SELECT p.article_id,p.digest||':'||a.revision::text AS digest,p.title,p.summary
    FROM (${publicKnowledge()}) p JOIN articles a ON a.id=p.article_id WHERE p.article_id=ANY(${ids}::text[])`;
  const active=new Map(docs.map(d=>[d.article_id,d]));
  for(const row of rows){
    const findings=row.result.findings.flatMap(f=>{
      const current=active.get(f.id);
      if(current?.digest!==f.digest||visible&&f.decision==="rejected")return [];
      // Public viewers get links and public text, never internal feed excerpts.
      const show=!visible||current.title.includes(f.quote)||current.summary.includes(f.quote);
      return [{...f,snippet:visible?"":f.snippet,quote:show?f.quote:"",reason:visible?"":f.reason}];
    });
    views.set(row.origin+"/"+row.repo,present(row,findings));
  }
  return views;
}

function present(row:Stored,findings:Finding[]){
  const {snapshot,scanned,shortlisted,assisted,model,policy}=row.result;
  const {overview,...quality}=snapshot;
  return {quality,scanned,shortlisted,assisted,model,policy,revision:revision(row),auto:row.auto_refresh,
    findings,commercial:maturity(findings)};
}

export async function stopRefresh({origin,repo}:z.infer<typeof command>,actor:string){
  return sql.begin(async tx=>{
    await tx`UPDATE project_assessments SET auto_refresh=false WHERE origin=${origin} AND repo=${repo}`;
    await audit(actor,"research.stop-project",origin,null,null,{repo},{db:tx});
    return {ok:true};
  });
}

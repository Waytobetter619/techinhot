import {sql,type Tx} from "../db.ts";
import {Conflict} from "../audit.ts";
import {preview,confirmTx,type Preview} from "./monitors.ts";
import {previewQuery,activate} from "../sources/plans.ts";
import {queryInput,type Query,day,date} from "../sources/queries.ts";
import {packInput,savePackTx} from "./packs.ts";

type Trial=Awaited<ReturnType<typeof previewQuery>>;
export function needsReview(q:Query,result:Trial){
  const days=1+(Date.parse(q.through??date(Date.now()))-Date.parse(q.from))/day;
  return result.incomplete||result.partial||result.total==null||result.total>100||days>31||q.hours<24;
}
async function attach(tx:Tx,member:string,request:string,watch:string){
  const packs=await tx`SELECT * FROM member_source_packs WHERE member_id=${member}
    AND (settings->'requests') ? ${request} ORDER BY id FOR UPDATE`;
  for(const p of packs){
    const {name,industry,full_feed,terms,sources,watches,articles,settings}=p;
    const next=packInput.parse({name,industry,full_feed,terms,sources,watches:[...new Set([...watches,watch])],articles,
      settings:{...settings,requests:settings.requests.filter((id:string)=>id!==request)}});
    await savePackTx(tx,member,next,{id:p.id,version:p.version,sync:true});
  }
}
async function enable(tx:Tx,id:string,revision:string){
  const [r]=await tx`SELECT r.*,t.output,u.team_id FROM source_requests r JOIN demand_trials t ON t.request_id=r.id
    JOIN team_members u ON r.member_id=u.id AND u.role='editor' AND u.revoked_at IS NULL
    WHERE r.id=${id} AND t.revision=${revision} AND t.stage='review' AND r.state='pending'
      AND t.updated_at>now()-interval '20 minutes' FOR UPDATE OF r,t`;
  if(!r||!r.output?.matched)throw new Conflict("试采已失效或无有效样本，请重新试采");
  const member=r.member_id;
  const watch=r.kind==="address"?(await confirmTx(tx,member,r.payload.url,r.output as Preview))?.id:
    await activate(tx,{team:r.team_id,member,spec:queryInput.parse(r.payload)},r.output.receipt);
  if(!watch)throw new Conflict("信源已变化，请再次试采");
  await attach(tx,member,id,watch);
  await tx`UPDATE demand_trials SET watch_id=${watch},stage='active',updated_at=now() WHERE request_id=${id}`;
  await tx`UPDATE source_requests SET state='approved' WHERE id=${id}`;
  return {id,state:"approved",stage:"active"};
}
export async function reviewDemand(tx:Tx,id:string,revision:string,action:"retry"|"approve"|"reject"){
  if(action==="approve"){
    if(process.env.COLLECT_ENABLED!=="true")throw new Conflict("采集已暂停");
    return enable(tx,id,revision);
  }
  const [row]=await tx`UPDATE demand_trials SET stage=${action==="retry"?"testing":"rejected"},reason=NULL,output=NULL,
      revision=gen_random_uuid(),updated_at=CASE WHEN ${action}='retry' THEN now()-interval '1 hour' ELSE now() END
    WHERE request_id=${id} AND revision=${revision} AND stage IN ('failed','review') RETURNING request_id AS id,stage`;
  if(!row)throw new Conflict("试采记录已变化，请刷新");
  if(action==="reject")await tx`UPDATE source_requests SET state='rejected' WHERE id=${id}`;
  return row;
}
export async function trialDemand(probe=preview,inspect=previewQuery){
  if(process.env.COLLECT_ENABLED!=="true")return;
  // A short lease keeps slow upstream reads out of the database transaction.
  const [r]=await sql`WITH candidate AS (
    SELECT r.id,r.kind,r.payload,r.member_id,u.team_id FROM source_requests r JOIN team_members u ON u.id=r.member_id
    LEFT JOIN demand_trials t ON r.id=t.request_id
    WHERE r.state='pending' AND u.revoked_at IS NULL AND u.role='editor'
      AND (t.request_id IS NULL OR (t.stage='testing' AND t.updated_at<now()-interval '5 minutes'))
    ORDER BY r.created_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1
  ), lease AS (
    INSERT INTO demand_trials(request_id,stage) SELECT id,'testing' FROM candidate
    ON CONFLICT(request_id) DO UPDATE SET revision=gen_random_uuid(),updated_at=now()
      WHERE demand_trials.stage='testing' AND demand_trials.updated_at<now()-interval '5 minutes'
    RETURNING request_id,revision
  ) SELECT c.*,l.revision FROM candidate c JOIN lease l ON c.id=l.request_id`;
  if(!r)return;
  try{
    const member=r.member_id,team=r.team_id;
    const spec=r.kind==="query"?queryInput.parse(r.payload):undefined;
    const result=spec?await inspect({member,team,spec}):await probe({kind:"preview",member,team,url:r.payload.url,intent:""});
    const ok=!!result.matched&&(!spec||!!(result as Trial).receipt);
    const automatic=spec&&ok&&!needsReview(spec,result as Trial);
    return await sql.begin(async tx=>{
      const [proof]=await tx`UPDATE demand_trials SET stage=${ok?"review":"failed"},output=${tx.json(result)},
        updated_at=now(),reason=${ok?null:"无有效样本或返回不完整"} WHERE request_id=${r.id}
        AND revision=${r.revision} AND stage='testing' RETURNING stage`;
      if(proof&&automatic)return enable(tx,r.id,r.revision);
      return proof;
    });
  }catch(e){
    return (await sql`UPDATE demand_trials SET stage='failed',reason=${e instanceof Conflict?e.message.slice(0,150):"上游读取或解析失败，请检查地址和权限"},
      updated_at=now() WHERE request_id=${r.id} AND revision=${r.revision} RETURNING stage`)[0];
  }
}
export async function queueTrials(){
  for(let n=0;n<5;n++)if(!await trialDemand())break;
}
export function adminDemands(){
  return sql`SELECT r.id,r.kind,r.created_at,
    CASE WHEN r.kind='address' THEN r.payload ELSE jsonb_build_object('operation',r.payload->>'operation',
      'from',r.payload->>'from','through',r.payload->>'through') END payload,
    t.stage,t.reason,t.revision,t.updated_at,t.updated_at<=now()-interval '20 minutes' AS expired,
    t.output->'samples' AS samples,t.output->'matched' AS matched,t.output->'total' AS total,t.output->>'recommendation' AS method,
    w.last_ok,w.failures
    FROM source_requests r LEFT JOIN demand_trials t ON t.request_id=r.id LEFT JOIN member_watches w ON w.id=t.watch_id
    WHERE r.state='pending' OR t.stage='active' ORDER BY (r.state='pending') DESC,r.created_at DESC LIMIT 200`;
}
export function myRequests(member:string){
  return sql`SELECT r.id,r.kind,r.payload,r.state,r.created_at,t.stage,t.reason,t.watch_id,w.name,w.last_ok,w.failures
    FROM source_requests r LEFT JOIN demand_trials t ON t.request_id=r.id LEFT JOIN member_watches w ON w.id=t.watch_id
    WHERE r.member_id=${member} ORDER BY r.created_at DESC LIMIT 200`;
}
export async function capabilities(team:string){
  const {schemas}=await import("../sources/queries.ts");
  const result:Record<string,string[]>={};
  for(const op of Object.keys(schemas) as (keyof typeof schemas)[]){
    const [access]=await sql`SELECT * FROM collection_access WHERE team_id=${team} AND operation=${op}`;
    result[op]=access?access.enabled?access.allowed_fields:[]:Object.keys({...schemas[op].remote,...schemas[op].local});
  }
  return result;
}

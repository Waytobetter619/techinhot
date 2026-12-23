import { z } from "zod";
import { sql } from "../db.ts";
import { indexItems,markerFor,type IndexItem } from "./knowledge-index.ts";
import { manualRequest } from "../providers/private-relay.ts";
import { binding } from "./discovery.ts";

const document=z.object({id:z.string().regex(/^[\w-]+$/),type:z.literal("manual"),knowledge_base_id:z.string(),
  title:z.string(),parse_status:z.string()});
const envelope=z.object({success:z.literal(true),data:z.unknown()});
type Target={team:string;kb:string;key:string;socket?:string};
type Task={article_id:string;digest:string|null;remote_id:string|null;state:string;attempts:number};

async function reconcile({team,kb,key,socket}:Target,task:Task,item?:IndexItem) {
  const marker=markerFor(team,kb,task.article_id);
  async function call(op:Parameters<typeof manualRequest>[3],id="",body="") {
    const response=await manualRequest(kb,key,marker,op,id,body,socket);
    if(!response.ok) throw new Error("Knowledge endpoint HTTP "+response.status);
    return envelope.parse(await response.json()).data;
  }
  // Recover an ambiguous create by its stable title marker before retrying.
  const results=z.array(document).max(1).parse(await call("find"));
  const found=results[0];
  if(found && (found.knowledge_base_id!==kb || !found.title.startsWith(marker+" ") ||
    (task.remote_id && task.remote_id!==found.id)))throw new Error("Knowledge identity mismatch");
  if(!item) {
    if(!found)return null;
    if(task.state!=="removing" || task.attempts>=3)await call("remove",found.id);
    return {remote:found.id,state:"removing"};
  }
  const prefix=marker+" "+item.digest+" ";
  if(found?.title.startsWith(prefix) && ["failed","cancelled"].includes(found.parse_status) && task.state!=="failed")
    throw new Error("Indexing failed");
  if(found?.title.startsWith(prefix) && !["failed","cancelled"].includes(found.parse_status))
    return {remote:found.id,state:found.parse_status==="completed"?"ready":"indexing"};
  const title=prefix+item.title.replace(/[^\p{L}\p{N} -]/gu," ").trim().slice(0,80);
  const process_config={summary_enabled:false,enable_multimodel:false,graph_enabled:false,
    question_generation_config:{enabled:false,question_count:0}};
  const payload={title,content:item.content,status:"publish",process_config};
  const saved=document.parse(await call(found?"update":"create",found?.id,JSON.stringify(payload)));
  if(saved.knowledge_base_id!==kb || !saved.title.startsWith(prefix) || (found && saved.id!==found.id))
    throw new Error("Knowledge acknowledgement mismatch");
  return {remote:saved.id,state:"indexing"};
}

// One singleton schedule; persist intent before network IO and commit each
// acknowledgement independently. No DB connection held waiting for the relay.
export async function syncKnowledge(socket?:string,limit=40) {
  const team=process.env.WEKNORA_SYNC_TEAM,key=process.env.WEKNORA_SYNC_KEY;
  if(process.env.COLLECT_ENABLED!=="true" || !team || !z.uuid().safeParse(team).success)return;
  const target=binding(team,!!process.env.WEKNORA_INDEX_BINDINGS);
  if(!target || target.origin!=="relay" || !(await sql`SELECT 1 FROM teams WHERE id=${team}`).length)return;
  const kb=target.kb;
  const items=await indexItems();
  const keys=[...items.values()].map(({article_id,digest})=>({article_id,digest}));
  await sql`INSERT INTO knowledge_exports(team_id,kb,article_id,digest,state)
    SELECT ${team},${kb},article_id,digest,'queued' FROM jsonb_to_recordset(${sql.json(keys)}::jsonb) pub(article_id text,digest text)
    ON CONFLICT(team_id,kb,article_id) DO UPDATE SET digest=excluded.digest,state='queued',
      attempts=0,due_at=now(),updated_at=now()
    WHERE knowledge_exports.digest IS DISTINCT FROM excluded.digest`;
  await sql`UPDATE knowledge_exports e SET digest=NULL,state='queued',attempts=0,due_at=now(),updated_at=now()
    WHERE team_id=${team} AND kb=${kb} AND digest IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset(${sql.json(keys)}::jsonb) pub(article_id text,digest text) WHERE pub.article_id=e.article_id)`;
  if(!key)return {processed:0};
  // Lease the rows atomically. A restart or relay outage must not lose intent.
  const tasks=await sql<Task[]>`WITH todo AS (
    SELECT article_id FROM knowledge_exports WHERE team_id=${team} AND kb=${kb}
      AND due_at<=now() ORDER BY (digest IS NULL) DESC,(state='ready'),due_at,article_id
      LIMIT ${limit} FOR UPDATE SKIP LOCKED
    ) UPDATE knowledge_exports e SET due_at=now()+interval '6 minutes'
      FROM todo WHERE e.team_id=${team} AND e.kb=${kb} AND e.article_id=todo.article_id RETURNING e.*`;
  let processed=0,failures=0;
  const next=async()=>{
    while(tasks.length&&failures<3){
      const t=tasks.shift()!;
      const item=items.get(t.article_id);
      if((item?.digest??null)!==t.digest)continue;
      const match=sql`team_id=${team} AND kb=${kb} AND article_id=${t.article_id} AND digest IS NOT DISTINCT FROM ${t.digest}`;
      try {
        const result=await reconcile({team,kb,key,socket},t,item);
        if(!result)await sql`DELETE FROM knowledge_exports WHERE ${match}`;
        else await sql`UPDATE knowledge_exports SET remote_id=${result.remote},state=${result.state},
          attempts=${result.state==="ready"?0:t.attempts+1},updated_at=now(),
          due_at=now()+${result.state==="ready"?86400:60}*interval '1 second' WHERE ${match}`;
        processed++;
      } catch (err) {
        await sql`UPDATE knowledge_exports SET state='failed',attempts=attempts+1,updated_at=now(),
          due_at=now()+${Math.min(60,2**Math.min(6,t.attempts))}*interval '1 minute' WHERE ${match}`;
        failures++;
        console.warn("Knowledge sync",err instanceof Error&&err.message.startsWith("Knowledge endpoint HTTP")?err.message:"unconfirmed");
      }
    }
  };
  await Promise.all(Array.from({length:4},next));
  if(failures)throw new Error("知识库同步未获确认，已保留任务等待重试");
  return {processed};
}

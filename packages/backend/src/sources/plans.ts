import {sql,type Db,type Tx} from "../db.ts";
import {Conflict} from "../audit.ts";
import {sha256} from "../lib/ids.ts";
import {identityKeyForUrl} from "../lib/url.ts";
import {canonical,compile,date,day,parsePage,readPublic,type Query,type Window,type Entry} from "./queries.ts";

type Phase="history"|"increment"|"revision";
type Cursor={phase:Phase;windows:Window[];through:number;complete?:boolean};
type Job={member:string;team:string;spec:Query};
export function initial(q:Query,now=Date.now(),phase:Phase="history",since?:number):Cursor{
  const c=compile(q);
  const through=Date.parse(c.end||date(now));
  return {phase,through,windows:[{lo:Math.max(Date.parse(c.start),since??0),hi:through,page:0}]};
}
export async function explain(team:string,q:Query,db:Db=sql){
  const [access]=await db`SELECT * FROM collection_access WHERE team_id=${team} AND operation=${q.operation}`;
  return compile(q,access?access.enabled?access.allowed_fields:[]:undefined);
}
export async function previewQuery(job:Job,read=readPublic){
  const c=await explain(job.team,job.spec),w=initial(job.spec).windows[0]!;
  const {items,total,incomplete}=parsePage(job.spec.operation,await read(c.request(w)));
  const hits=items.filter(r=>c.matches(r,w));
  const partial=incomplete||!!(total&&total>items.length)||total===null&&items.length===c.size;
  const [row]=hits.length&&!incomplete?await sql`INSERT INTO collection_receipts(member_id,fingerprint)
    VALUES(${job.member},${sha256(canonical([job.spec,c.contract]))}) RETURNING id`:[];
  return {receipt:row?.id,partial,incomplete,total,count:items.length,matched:hits.length,samples:hits.slice(0,6),...c.explain};
}
export async function activate(tx:Tx,job:Job,receipt:string){
  const {team,member,spec:q}=job,c=await explain(team,q,tx);
  if(c.explain.unsupported.length)throw new Conflict("字段权限或条件已变化，请重新试采");
  const [proof]=await tx`UPDATE collection_receipts SET consumed_at=now() WHERE id=${receipt} AND member_id=${member}
    AND consumed_at IS NULL AND expires_at>now() AND fingerprint=${sha256(canonical([q,c.contract]))} RETURNING id`;
  if(!proof)throw new Conflict("试采确认过期、已使用或条件已改变");
  // Only these credential-free public endpoints may opt into sharing. Private requests are member scoped.
  const scope=q.share?"open-v1":"private:"+member;
  const [p]=await tx`INSERT INTO collection_plans(fingerprint,scope,contract,spec,checkpoint)
    VALUES(${sha256(scope+c.fingerprint)},${scope},${c.contract},${tx.json(q)},${tx.json(initial(q))})
    ON CONFLICT(fingerprint) DO UPDATE SET next_run=coalesce(collection_plans.next_run,now()) RETURNING id,last_ok`;
  const label=(q.operation==="Q02"?"arXiv":q.operation==="Q04"?"GitHub":"提交跟踪")+" · "+c.explain.remote.slice(1).join(" ");
  const [watch]=await tx`INSERT INTO member_watches(member_id,kind,watch_key,name,plan,last_ok)
    VALUES(${member},'address',${"plan:"+p!.id},${label.slice(0,180)},${tx.json({collection:p!.id,include:[],exclude:[]})},${p!.last_ok})
    ON CONFLICT(member_id,kind,watch_key) DO UPDATE SET name=excluded.name RETURNING id`;
  await tx`INSERT INTO watch_evidence(watch_id,url_key,revision,title,url,excerpt,published_at,observed_at,digest)
    SELECT ${watch!.id},native_id,revision,payload->>'title',payload->>'url',left(payload->>'excerpt',1800),
    (payload->>'published')::timestamptz,(payload->>'published')::timestamptz,digest FROM collection_records WHERE plan_id=${p!.id}
    ON CONFLICT DO NOTHING`;
  return watch!.id as string;
}
async function subscribers(tx:Tx,p:Record<string,any>){
  const list=await tx`SELECT w.id,m.team_id FROM member_watches w JOIN team_members m ON m.id=w.member_id
    WHERE w.plan->>'collection'=${p.id} AND m.revoked_at IS NULL AND m.role='editor'
      AND EXISTS(SELECT 1 FROM member_source_packs b WHERE b.member_id=w.member_id AND w.id=ANY(b.watches))
    FOR SHARE OF m FOR UPDATE OF w`;
  const eligible:string[]=[];
  for(const w of list){
    const c=await explain(w.team_id,p.spec,tx);
    if(c.contract===p.contract&&!c.explain.unsupported.length)eligible.push(w.id);
    else await tx`UPDATE member_watches SET failures=greatest(failures,1) WHERE id=${w.id}`;
  }
  return eligible;
}
export function advance(cursor:Cursor,q:Query,batch:ReturnType<typeof parsePage>){
  const {size}=compile(q),{total,incomplete,items}=batch;
  const [w,...tail]=cursor.windows as [Window,...Window[]];
  const cap=q.operation==="Q02"?10000:1000;
  const split=incomplete||total!==null&&total>cap||total===null&&w.page===1&&items.length===size;
  if(split){
    if(w.lo>=w.hi)throw new Conflict("单日仍被截断，缩小条件后重新试采");
    const mid=w.lo+Math.floor((w.hi-w.lo)/day/2)*day;
    return {...cursor,windows:[{lo:w.lo,hi:mid,page:0},{lo:mid+day,hi:w.hi,page:0},...tail],split:true};
  }
  const more=total===null?items.length===size:w.page*size+items.length<total;
  if(total!==null&&(more&&items.length<size||w.page*size+items.length>total))throw new Conflict("分页结果缺失或总数变化，保留断点");
  if(more)tail.unshift({...w,page:w.page+1});
  return {...cursor,windows:tail,complete:!tail.length,split:false};
}
async function persist(tx:Tx,id:string,watch:string[],items:Entry[],phase:Phase){
  let added=0,revised=0;
  for(const item of items){
    const digest=sha256(canonical(item)),key=item.id.startsWith("arxiv:")?identityKeyForUrl(item.url)!:item.id;
    const [record]=await tx`INSERT INTO collection_records(plan_id,native_id,digest,revision,payload)
      VALUES(${id},${key},${digest},1,${tx.json(item as any)})
      ON CONFLICT(plan_id,native_id) DO UPDATE SET revision=collection_records.revision+1,digest=excluded.digest,
        payload=excluded.payload,updated_at=now() WHERE collection_records.digest<>excluded.digest
        AND coalesce((collection_records.payload->>'version')::int,0)<=coalesce((excluded.payload->>'version')::int,0)
      RETURNING revision`;
    if(!record)continue;
    if(record.revision===1)added++;else revised++;
    await tx`INSERT INTO collection_versions(plan_id,native_id,revision,payload) VALUES(${id},${key},${record.revision},${tx.json(item as any)})`;
    await tx`INSERT INTO watch_evidence(watch_id,url_key,revision,title,url,excerpt,published_at,observed_at,digest)
      SELECT unnest(${watch}::uuid[]),${key},${record.revision},${item.title},${item.url},${item.excerpt.slice(0,1800)},${item.published}::timestamptz,
      CASE WHEN ${phase}='increment' THEN now() ELSE ${item.published}::timestamptz END,${digest}`;
  }
  return {added,revised};
}
export async function runPage(read=readPublic,now=Date.now()){
  const [p]=await sql`UPDATE collection_plans SET lease=gen_random_uuid(),lease_until=now()+interval '3 minutes'
    WHERE id=(SELECT id FROM collection_plans WHERE next_run<=now() AND (lease_until IS NULL OR lease_until<now())
      ORDER BY next_run,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
  if(!p)return;
  const q:Query=p.spec,c=compile(q);
  let cursor:Cursor=p.checkpoint;
  if(cursor.complete){
    const full=!!c.end||!!c.id||!p.last_full||now-Number(p.last_full)>=7*day;
    cursor=full?initial(q,now,"revision"):initial(q,now,"increment",cursor.through-2*day);
  }
  const w=cursor.windows[0]!,phase=cursor.phase;
  let batch:ReturnType<typeof parsePage>|undefined,next:ReturnType<typeof advance>|undefined,reason="";
  try{
    if((await sql.begin(tx=>subscribers(tx,p))).length){
      batch=parsePage(q.operation,await read(c.request(w)));
      next=advance(cursor,q,batch);
    }
  }catch(e){reason=e instanceof Conflict?e.message:"读取超时、网络异常或响应不完整";}
  return sql.begin(async tx=>{
    if(!(await tx`SELECT id FROM collection_plans WHERE id=${p.id} AND lease=${p.lease} FOR UPDATE`).length)return;
    const ids=await subscribers(tx,p);
    const paused=!ids.length||!batch&&!reason,failed=!!reason;
    const state=paused?"paused":failed?"failed":next?.split?"split":batch?.items.length?"ok":"empty";
    const valid=!paused&&!failed&&!next?.split;
    const hits=valid?batch!.items.filter(r=>c.matches(r,w)):[];
    const {added,revised}=await persist(tx,p.id,ids,hits,phase);
    const delay=failed?Math.min(24*60,5*2**Math.min(p.failures,9)):next?.complete?q.hours*60:0;
    const [run]=await tx`INSERT INTO collection_runs(plan_id,phase,window_start,window_end,page,state,found,added,revised,reason)
      VALUES(${p.id},${phase},${new Date(w.lo)},${new Date(w.hi+day-1)},${w.page+1},${state},${batch?.items.length??0},${added},${revised},
        ${paused?"没有有效订阅，或字段授权已变化":reason||(next?.split?"超限或不完整，分窗续采":null)}) RETURNING *`;
    await tx`UPDATE collection_plans SET checkpoint=${tx.json(!paused&&next?next:cursor)},lease=NULL,lease_until=NULL,
      failures=CASE WHEN ${failed} THEN failures+1 ELSE 0 END,last_ok=CASE WHEN ${valid} THEN now() ELSE last_ok END,
      last_full=CASE WHEN ${valid&&!!next?.complete&&phase!=="increment"} THEN now() ELSE last_full END,
      next_run=CASE WHEN ${paused} THEN NULL ELSE now()+${delay}*interval '1 minute' END WHERE id=${p.id}`;
    if(!paused){
      await tx`DELETE FROM watch_runs WHERE watch_id=ANY(${ids}::uuid[]) AND checked_at<now()-interval '30 days'`;
      await tx`UPDATE member_watches SET last_ok=CASE WHEN ${valid} THEN now() ELSE last_ok END,
        failures=CASE WHEN ${failed} THEN failures+1 ELSE 0 END WHERE id=ANY(${ids}::uuid[])`;
      await tx`INSERT INTO watch_runs(watch_id,outcome,fetched,matched,changed)
        SELECT unnest(${ids}::uuid[]),${failed?"fetch_failed":state==="empty"?"empty":"ok"},${batch?.items.length??0},${hits.length},${added+revised}`;
    }
    return run;
  });
}
export async function schedulePlans(){
  if(process.env.COLLECT_ENABLED==="true")await runPage();
}
export async function planStatus(member:string){
  const rows=await sql`SELECT w.id,w.name,w.last_ok,w.failures,p.spec,p.contract,p.next_run,p.last_full,p.checkpoint,m.team_id,
    (SELECT json_agg(v) FROM (SELECT v.native_id,v.revision,v.recorded_at,r.first_seen,v.payload->>'title' title,
       v.payload->>'url' url,v.payload->>'version' version,v.payload->>'stars' stars
       FROM collection_versions v JOIN collection_records r USING(plan_id,native_id)
       JOIN watch_evidence e ON e.watch_id=w.id AND e.url_key=v.native_id AND e.revision=v.revision
       WHERE v.plan_id=p.id ORDER BY v.recorded_at DESC,v.native_id LIMIT 10) v) AS versions,
    (SELECT max(e.published_at) FROM watch_evidence e WHERE e.watch_id=w.id) AS published,
    (SELECT json_agg(b.name) FROM member_source_packs b WHERE b.member_id=w.member_id AND w.id=ANY(b.watches)) AS packs,
    (SELECT json_agg(x) FROM (SELECT phase,state,reason,window_start,window_end,page,found,added,revised,checked_at
      FROM collection_runs r WHERE r.plan_id=p.id AND r.checked_at>=w.created_at ORDER BY r.id DESC LIMIT 5) x) AS runs
    FROM member_watches w JOIN team_members m ON m.id=w.member_id JOIN collection_plans p ON p.id::text=w.plan->>'collection'
    WHERE w.member_id=${member}`;
  return Promise.all(rows.map(async r=>{
    const c=await explain(r.team_id,r.spec);
    return {...r,packs:r.packs as string[]|null,paused:!r.packs||!r.next_run||c.contract!==r.contract||!!c.explain.unsupported.length};
  }));
}

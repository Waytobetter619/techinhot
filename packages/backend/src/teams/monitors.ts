import { sql, type Db,type Tx } from "../db.ts";
import { config } from "../config.ts";
import { Conflict } from "../audit.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { sha256 } from "../lib/ids.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";
import { platformRoute,readListing } from "../sources/probe-gateway.ts";
import { fetchPage,collectItems,type Item } from "../sources/monitor-tools.ts";
import { poolSource,poolPreview } from "../publication/monitor.ts";
import { requireVerified,scheduleDiscovery } from "./candidates.ts";
import { teamBilling } from "./budget.ts";
import { matches,inspectAddress,understand,type Plan,type Filter } from "./intake.ts";

export type Investigation = { member:string; team:string } & (
  {kind:"queryFields";query:string;operation:"Q02"|"Q04"|"D17"} | {kind:"collection";spec:import("../sources/queries.ts").Query} | {kind:"preview";url:string;intent:string;candidateId?:string} | {kind:"suggest";query:string;topicId?:string} |
  {kind:"research";query:string;pack?:string;edition?:string;scope:"public"|"personal"|"all"|"address";knowledge:boolean} |
  {kind:"question";query:string;localOnly?:boolean} |
  {kind:"lookup";query:string;provider:"weknora"} |
  {kind:"lookup";query:string;provider:"yuanbao";reviewId:string;confirmed:true}
);
export type Preview = Awaited<ReturnType<typeof inspectAddress>> | NonNullable<Awaited<ReturnType<typeof poolPreview>>>;

export async function preview(job:Extract<Investigation,{kind:"preview"}>) {
  if(job.candidateId)await requireVerified(sql,job.member,job.candidateId,job.url);
  return teamBilling.run(job.team,async()=>{
    const route=platformRoute(job.url);
    const mapped=route?.channelType==="rss"&&"feedUrl" in route?route.feedUrl:null;
    const source=await poolSource(job.url)??(mapped?await poolSource(mapped):undefined);
    if(source){
      const {include,exclude,assisted}=await understand(job,source.name,["feed"]);
      return poolPreview(source,{include,exclude,assisted});
    }
    const trial=await inspectAddress(job);
    if(trial.plan.target!==job.url){
      const discovered=await poolSource(trial.plan.target);
      const {include,exclude,assisted}=trial.plan;
      if(discovered)return poolPreview(discovered,{include,exclude,assisted});
    }
    return trial;
  });
}

export async function follow(member:string,kind:"topic"|"source",value:string,filter?:Filter) {
  return sql.begin(tx=>followTx(tx,member,kind,value,filter));
}
async function followTx(tx:Tx,member:string,kind:"topic"|"source",value:string,filter?:Filter){
  const personal=filter&&(filter.include.length||filter.exclude.length)?filter:null;
  const key=personal?sha256(JSON.stringify([value,personal.include,personal.exclude])):kind==="source"?value:value.toLowerCase();
    if(kind==="source"&&(await tx`SELECT 1 FROM source_candidates WHERE member_id=${member}
      AND source_id=${value} AND decision!='approved' FOR SHARE`).length)
      throw new Conflict("此来源已列入候选，请在核验中心确认后关注");
    const [row]=await tx`INSERT INTO member_watches(member_id,kind,watch_key,name,source_id,source_filter)
    SELECT ${member},${kind},${key},coalesce(s.name,${value}),s.id,${personal?sql.json(personal):null}
    FROM (VALUES(1)) AS v(n) LEFT JOIN sources s ON ${kind}='source' AND s.id=${value}
      AND s.enabled AND s.participation_mode='editorial'
    WHERE ${kind}='topic' OR s.id IS NOT NULL
    ON CONFLICT(member_id,kind,watch_key) DO UPDATE SET name=excluded.name RETURNING id`;
    return row;
}

// Group only identical public GETs. Query strings and acquisition paths are
// significant. Neither a member's terms nor their notes enter the fetch.
function queueWatch(id:string,plan:Plan,tx?:Db){
  const singletonKey=sha256(JSON.stringify([plan.transport??"web",plan.target]));
  return enqueue(QUEUES.monitor,{id},{singletonKey},tx);
}

export async function confirm(member:string,url:string,proposal:Preview,candidateId?:string) {
  return sql.begin(tx=>confirmTx(tx,member,url,proposal,candidateId));
}
export async function confirmTx(tx:Tx,member:string,url:string,proposal:Preview,candidateId?:string){
  if(candidateId)await requireVerified(tx,member,candidateId,url);
  if(!proposal.matched)throw new Conflict("没有符合需求的样本，请调整需求后重新试采");
  if("sourceId" in proposal)return followTx(tx,member,"source",proposal.sourceId,proposal.filter);
  const {plan}=proposal;
    const key=sha256(JSON.stringify([url,plan.include,plan.exclude,plan.mode]));
    // Join a successful collection cycle even when confirmations are staggered.
    const [row]=await tx`INSERT INTO member_watches(member_id,kind,watch_key,name,plan,next_run)
      SELECT ${member},'address',${key},${proposal.name},${tx.json(plan)},coalesce(min(w.next_run),now())
      FROM member_watches w JOIN team_members m ON m.id=w.member_id
      WHERE w.kind='address' AND w.plan->>'target'=${plan.target}
        AND coalesce(w.plan->>'transport','web')=${plan.transport??"web"}
        AND w.last_ok IS NOT NULL AND w.failures=0 AND w.next_run BETWEEN now() AND now()+interval '30 minutes'
        AND m.revoked_at IS NULL AND m.role='editor'
      ON CONFLICT(member_id,kind,watch_key) DO UPDATE SET plan=excluded.plan,name=excluded.name,
        next_run=CASE WHEN member_watches.plan=excluded.plan THEN member_watches.next_run ELSE excluded.next_run END
      RETURNING id,next_run<=now() AS due`;
    if(row!.due)await queueWatch(row!.id,plan,tx);
    return {id:row!.id as string};
}

export async function scheduleWatches(){
  const due=await sql<{id:string;plan:Plan}[]>`SELECT id,plan FROM (
    SELECT DISTINCT ON (w.plan->>'target',coalesce(w.plan->>'transport','web')) w.id,w.plan,w.next_run
    FROM member_watches w JOIN team_members m ON m.id=w.member_id
    WHERE w.kind='address' AND m.revoked_at IS NULL AND m.role='editor' AND w.next_run<=now()
    ORDER BY w.plan->>'target',coalesce(w.plan->>'transport','web'),w.next_run,w.id
  ) grouped ORDER BY next_run,id LIMIT 100`;
  for(const row of due)await queueWatch(row.id,row.plan);
  await scheduleDiscovery();
}

type Watch={id:string;plan:Plan};
async function deliver(watch:Watch,lease:Date,next:Date,items:Item[]|undefined) {
  const {id,plan}=watch;
  return sql.begin(async tx=>{
    const [current]=await tx`SELECT w.id FROM member_watches w JOIN team_members m ON m.id=w.member_id
      WHERE w.id=${id} AND w.next_run=${lease} AND w.plan=${tx.json(plan)}
        AND m.revoked_at IS NULL AND m.role='editor' FOR UPDATE OF w`;
    if(!current)return;
    await tx`DELETE FROM watch_runs WHERE watch_id=${id} AND checked_at<now()-interval '30 days'`;
    if(!items?.length){
      await tx`INSERT INTO watch_runs(watch_id,outcome) VALUES(${id},${items?"empty":"fetch_failed"})`;
      await tx`UPDATE member_watches SET failures=failures+1,
        next_run=now()+interval '10 minutes'*power(2,least(failures,6)) WHERE id=${id}`;
      return {failed:true as const};
    }
    const records=items.filter(item=>matches(item,plan)).map(item=>({...item,key:sha256(identityKeyForUrl(item.url)!),
      digest:sha256(JSON.stringify([item.title,item.excerpt,item.published]))}));
    const changed = await tx`INSERT INTO watch_evidence(watch_id,url_key,revision,title,url,excerpt,published_at,digest)
      SELECT ${id},x.key,coalesce(old.revision,0)+1,x.title,x.url,x.excerpt,x.published,x.digest
      FROM jsonb_to_recordset(${tx.json(records)}::jsonb) x(key text,title text,url text,excerpt text,published timestamptz,digest text)
      LEFT JOIN LATERAL (SELECT revision,digest FROM watch_evidence WHERE watch_id=${id} AND url_key=x.key ORDER BY revision DESC LIMIT 1) old ON true
      WHERE x.digest IS DISTINCT FROM old.digest`;
    await tx`UPDATE member_watches SET last_ok=now(),next_run=${next},failures=0 WHERE id=${id}`;
    await tx`INSERT INTO watch_runs(watch_id,outcome,fetched,matched,changed)
      VALUES(${id},'ok',${items.length},${records.length},${changed.count})`;
    return {changed:changed.count};
  });
}

export async function collectWatch(id:string,read=readListing){
  if(config.allowPrivateNetworkFetch)throw new Error("需要公网地址检查");
  // A bounded claim survives concurrent workers and expires after a crash.
  // Release the transaction before network I/O. Recheck every grant on delivery.
  const start=Date.now(),lease=new Date(start+3*60_000),next=new Date(start+30*60_000);
  const group=await sql<Watch[]>`WITH anchor AS (
    SELECT w.plan FROM member_watches w JOIN team_members m ON m.id=w.member_id
    WHERE w.id=${id} AND w.kind='address' AND w.next_run<=now() AND m.revoked_at IS NULL AND m.role='editor'
  ), due AS (
    SELECT w.id FROM member_watches w JOIN team_members m ON m.id=w.member_id CROSS JOIN anchor a
    WHERE w.kind='address' AND w.next_run<=now() AND m.revoked_at IS NULL AND m.role='editor'
      AND w.plan->>'target'=a.plan->>'target'
      AND coalesce(w.plan->>'transport','web')=coalesce(a.plan->>'transport','web')
    ORDER BY w.id FOR UPDATE OF w
  )
  UPDATE member_watches w SET next_run=${lease} FROM due WHERE w.id=due.id RETURNING w.id,w.plan`;
  if(!group.length)return;
  const {target,transport}=group[0]!.plan;
  const page=await fetchPage(target,transport,read).catch(()=>null);
  const cache=new Map<string,Item[]>();
  let result;
  for(const watch of group){
    const plan=watch.plan;
    const key=JSON.stringify([plan.mode,plan.rule]);
    if(page&&!cache.has(key)){
      try{cache.set(key,collectItems(page,plan));}
      catch{cache.set(key,[]);}
    }
    const outcome=await deliver(watch,lease,next,cache.get(key));
    if(watch.id===id)result=outcome;
  }
  return result;
}

export function watches(member:string) {
  return sql`SELECT w.id,w.kind,w.name,w.source_id,w.last_ok,w.next_run,w.failures,coalesce(w.plan,w.source_filter)->'include' AS terms,
    coalesce(w.plan,w.source_filter)->'exclude' AS exclusions,w.created_at,n.body,coalesce(n.version,0) AS version
    FROM member_watches w LEFT JOIN LATERAL (SELECT body,version FROM watch_notes
      WHERE watch_id=w.id ORDER BY version DESC LIMIT 1) n ON true
    WHERE w.member_id=${member} ORDER BY w.created_at DESC,w.id`;
}

export async function saveNote(member:string,id:string,version:number,body:string) {
  return sql.begin(async tx=>{
    if (!(await tx`SELECT id FROM member_watches WHERE id=${id} AND member_id=${member} FOR UPDATE`).length) return null;
    const [note] = await tx`INSERT INTO watch_notes(watch_id,version,body) SELECT ${id},${version+1},${body}
      WHERE (SELECT coalesce(max(version),0) FROM watch_notes WHERE watch_id=${id})=${version} RETURNING version`;
    if (!note) throw new Conflict("笔记已更新，请刷新后重新编辑");
    return note;
  });
}

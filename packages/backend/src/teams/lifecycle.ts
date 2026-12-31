import {z} from "zod";
import {sourcePacks} from "@aihot/industry/source-packs";
import {beijingDate,beijingMidnight,addDays} from "@aihot/contracts/time";
import {sql,type Db} from "../db.ts";
import {Conflict} from "../audit.ts";
import {sha256} from "../lib/ids.ts";
import {scoredPacks,individualHits} from "../publication/monitor.ts";
import {listedCondition} from "../publication/scope.ts";
import {packInput,savePackTx} from "./packs.ts";
import {deliveryPreview,deliveryInput,startDeliveryTx} from "./delivery.ts";

export async function featured(db:Db=sql){
  const pool=await db`SELECT s.id,coalesce(l.industries,'{}') AS industries,coalesce(l.topics,s.tags) AS topics
    FROM sources s LEFT JOIN pool_labels l ON l.source_id=s.id
    WHERE s.enabled AND s.participation_mode='editorial' ORDER BY s.id`;
  const industries=new Set<string>([...pool.flatMap(s=>s.industries),...sourcePacks.map(s=>s.industry)]);
  return [...industries].flatMap(industry=>{
    const seed=sourcePacks.find(s=>s.industry===industry);
    const labelled=pool.filter(s=>s.industries.includes(industry));
    const sources=(labelled.length?labelled:pool.filter(s=>seed?.sources.includes(s.id))).map(s=>String(s.id));
    if(!sources.length)return [];
    const terms=[...new Set<string>(labelled.length?labelled.flatMap(s=>s.topics):seed?.terms)].filter(t=>t.trim()&&t.length<=80).sort().slice(0,24);
    const data={name:industry,industry,sources,terms,full_feed:true,watches:[],articles:[]};
    return [{...data,key:sha256(JSON.stringify(data))}];
  });
}
export const subscribeInput=z.object({key:z.string().length(64),schedule:deliveryInput}).strict();
export async function subscribe(member:string,input:z.infer<typeof subscribeInput>,preview:boolean){
  const entry=(await featured()).find(p=>p.key===input.key);
  if(!entry)throw new Conflict("精选包已更新，请刷新后重试");
  const {key,...draft}=entry;
  const data=packInput.parse(draft);
  if(preview)return deliveryPreview(member,"00000000-0000-0000-0000-000000000000",input.schedule.days,data);
  return sql.begin(async tx=>{
    const row=await savePackTx(tx,member,data);
    const linked=await tx`INSERT INTO pack_subscriptions(member_id,pack_id,industry,baseline)
      VALUES(${member},${row!.id},${entry.industry},${tx.json(entry)}) ON CONFLICT DO NOTHING`;
    if(!linked.count)throw new Conflict("已订阅此精选包，请在监测管理查看");
    return startDeliveryTx(tx,member,row!.id,input.schedule);
  });
}
export async function syncFeatured(){
  const subs=await sql`SELECT x.member_id,x.pack_id,x.industry FROM pack_subscriptions x JOIN team_members m
    ON m.id=x.member_id AND m.revoked_at IS NULL`;
  if(!subs.length)return;
  const presets=await featured();
  for(const {member_id:member,pack_id:id,industry} of subs){
    const entry=presets.find(p=>p.industry===industry);
    await sql.begin(async tx=>{
      const [live]=await tx`SELECT p.version,x.baseline,x.notice FROM member_source_packs p
        JOIN pack_subscriptions x ON x.member_id=p.member_id AND x.pack_id=p.id
        WHERE p.member_id=${member} AND p.id=${id} FOR UPDATE OF p,x SKIP LOCKED`;
      if(!live||live.baseline.key===entry?.key)return;
      if(entry){
        const blocked=await tx`SELECT FROM source_candidates WHERE member_id=${member} AND decision!='approved'
          AND source_id=ANY(${entry.sources.filter(id=>!live.baseline.sources.includes(id))}::text[]) LIMIT 1`;
        if(blocked.length){
          await tx`UPDATE pack_subscriptions SET notice=${tx.json({message:"精选包新增了待核验来源，核验完成后同步"})}
            WHERE member_id=${member} AND pack_id=${id}`;
          return;
        }
      }
      if(!entry||entry.sources.length>200){
        await tx`UPDATE pack_subscriptions SET notice=${tx.json({message:"精选包暂不可用，已保留原设置"})}
          WHERE member_id=${member} AND pack_id=${id}`;
        return;
      }
      const {key,...draft}=entry;
      const before:string[]=live.baseline.sources;
      const notice={added:entry.sources.filter(s=>!before.includes(s)),removed:before.filter(s=>!entry.sources.includes(s)),at:new Date().toISOString()};
      await savePackTx(tx,member,packInput.parse(draft),{id,version:live.version,sync:true});
      await tx`UPDATE pack_subscriptions SET baseline=${tx.json(entry)},notice=${tx.json(notice)}
        WHERE member_id=${member} AND pack_id=${id}`;
    });
  }
}

// Both rule sets run against the same still-visible corpus. No writes to monitoring or briefing history.
export async function refilter(member:string,id:string,version:number,days:number,offset:number){
  const [row]=await sql`SELECT snapshot FROM pack_history WHERE member_id=${member} AND pack_id=${id} AND version=${version}`;
  if(!row)return null;
  const since=new Date(Date.now()-days*86400000);
  const [result]=await sql`WITH old AS (
      SELECT DISTINCT ON(url) url,title,observed,accepted,reason FROM (${scoredPacks(member,null,row.snapshot)}) h
      WHERE observed>=${since} ORDER BY url,accepted DESC,observed DESC,record_key
    ), live AS (
      SELECT DISTINCT ON(url) url,title,observed,accepted,reason FROM (${scoredPacks(member,id)}) h
      WHERE observed>=${since} ORDER BY url,accepted DESC,observed DESC,record_key
    ), comparison AS (
      SELECT url,coalesce(l.title,o.title) title,coalesce(l.observed,o.observed) observed,l.reason,
        coalesce(o.accepted,false) was,coalesce(l.accepted,false) accepted
      FROM old o FULL JOIN live l USING(url)
    ) SELECT count(*) FILTER(WHERE was)::int previous,count(*) FILTER(WHERE accepted)::int current,
        count(*) FILTER(WHERE accepted AND NOT was)::int added,count(*) FILTER(WHERE was AND NOT accepted)::int removed,
        (SELECT json_agg(t) FROM (SELECT * FROM comparison WHERE was<>accepted ORDER BY observed DESC,url LIMIT 50 OFFSET ${offset}) t) changes
      FROM comparison WHERE EXISTS(SELECT FROM member_source_packs WHERE member_id=${member} AND id=${id})`;
  return result;
}

export const binding=z.object({name:z.string().trim().min(1).max(80),kind:z.enum(["brief","library"]),
  packs:z.array(z.uuid()).min(1).max(32).transform(ids=>[...new Set(ids)].sort()),edit:z.object({id:z.uuid(),revision:z.int().positive()}).optional()}).strict();
export function bind(member:string,data:z.infer<typeof binding>){
  return sql.begin(async tx=>{
    const rows=await tx`SELECT id FROM member_source_packs WHERE member_id=${member} AND id=ANY(${data.packs}::uuid[]) ORDER BY id FOR UPDATE`;
    if(rows.length!==data.packs.length)throw new Conflict("只能绑定自己的有效信源包");
    const result=data.edit?await tx`UPDATE pack_dependents SET pack_ids=${data.packs}::uuid[],paused=false,revision=revision+1
      WHERE id=${data.edit.id} AND member_id=${member} AND kind=${data.kind} AND revision=${data.edit.revision} RETURNING id`:
      await tx`INSERT INTO pack_dependents(member_id,kind,name,pack_ids) VALUES(${member},${data.kind},${data.name},${data.packs}::uuid[])
        ON CONFLICT DO NOTHING RETURNING id`;
    if(!result.length)throw new Conflict("名称重复或关联已变更，请刷新后重试");
    return result[0];
  });
}
export async function dependencies(member:string){
  return sql`SELECT id,name,kind,pack_ids,paused,revision,
    (SELECT json_agg(q) FROM (SELECT bucket,jsonb_array_length(records) AS hits FROM pack_outputs
       WHERE member_id=${member} AND dependent_id=d.id ORDER BY bucket DESC LIMIT 90) q) outputs
    FROM pack_dependents d WHERE member_id=${member} ORDER BY name`;
}
export async function materializePacks(now=new Date()){
  const active=await sql`SELECT d.* FROM pack_dependents d JOIN team_members u ON u.id=d.member_id
    WHERE NOT d.paused AND u.revoked_at IS NULL AND u.role='editor'`;
  for(const d of active)await sql.begin(async tx=>{
    const today=beijingDate(now),brief=d.kind==="brief",bucket=brief?addDays(today,-1):today;
    const packs=await tx`SELECT id,version FROM member_source_packs WHERE member_id=${d.member_id}
      AND id=ANY(${d.pack_ids}::uuid[]) ORDER BY id FOR SHARE`;
    if(!(await tx`SELECT FROM pack_dependents WHERE id=${d.id} AND revision=${d.revision} FOR UPDATE SKIP LOCKED`).length)return;
    if(brief&&(await tx`SELECT FROM pack_outputs WHERE dependent_id=${d.id} AND bucket=${bucket}`).length)return;
    await tx`WITH hits AS (
      SELECT DISTINCT ON(record_key) record_key,revision FROM (${scoredPacks(d.member_id,null)}) q
      WHERE accepted AND watch=ANY(${d.pack_ids}::uuid[]) AND observed<=${now}
        AND (NOT ${brief} OR (observed>=${beijingMidnight(bucket)} AND observed<${beijingMidnight(today)}))
      ORDER BY record_key,revision DESC
    ), fresh AS (
      SELECT h.* FROM hits h WHERE ${brief} OR NOT EXISTS(
        SELECT FROM pack_outputs o CROSS JOIN LATERAL jsonb_to_recordset(o.records) r(record_key text,revision int)
        WHERE o.dependent_id=${d.id} AND r.record_key=h.record_key AND r.revision>=h.revision)
    ) INSERT INTO pack_outputs(member_id,dependent_id,bucket,versions,records)
      SELECT ${d.member_id},${d.id},${bucket},${tx.json([...packs])},jsonb_agg(to_jsonb(f)) FROM fresh f HAVING count(*)>0
      ON CONFLICT(dependent_id,bucket) DO UPDATE SET records=pack_outputs.records||excluded.records WHERE NOT ${brief}`;
  });
}
export function readOutput(member:string,id:string,bucket:string,offset:number){
  return sql`WITH refs AS (SELECT r.* FROM pack_outputs o CROSS JOIN LATERAL jsonb_to_recordset(o.records) r(record_key text,revision int)
    WHERE member_id=${member} AND dependent_id=${id} AND o.bucket=${bucket}),
    items AS (
      SELECT p.url,p.title,s.name AS source,p.summary AS excerpt,p.published_at published,p.revision<>r.revision AS revised
      FROM refs r JOIN publications p ON r.record_key='p:'||p.article_id JOIN sources s ON s.id=p.source_id
      WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
      UNION ALL SELECT h.url,h.title,h.source,h.excerpt,h.published,h.revision<>r.revision FROM refs r
        JOIN (${individualHits(member,null)}) h USING(record_key)
    ) SELECT * FROM items ORDER BY published DESC NULLS LAST,url LIMIT 51 OFFSET ${offset}`;
}

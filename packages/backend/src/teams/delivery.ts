import {beijingDate,beijingTime,beijingAt} from "@aihot/contracts/time";
import {z} from "zod";
import {sql,type Tx} from "../db.ts";
import {Conflict} from "../audit.ts";
import {individualHits,scoredPacks} from "../publication/monitor.ts";
import {listedCondition} from "../publication/scope.ts";

export const deliveryInput=z.object({
  version:z.int().positive(),days:z.union([z.literal(0),z.literal(1),z.literal(7),z.literal(30)]).default(7),
  cadence:z.enum(["hour","day","week","fortnight","month"]),
  hour:z.int().min(0).max(23),minute:z.int().min(0).max(59)
}).strict();
type Spec=z.infer<typeof deliveryInput>;
const day=86400000;
export function nextDelivery(t:Date,cadence:Spec["cadence"],hour:number,minute:number){
  // UTC+8. Weekly deliveries use Monday, monthly deliveries the first.
  const local=new Date(beijingDate(t)+"T"+beijingTime(t)+":00Z");
  const next=new Date(local);
  next.setUTCHours(cadence==="hour"?local.getUTCHours():hour,minute,0,0);
  if(cadence==="month")next.setUTCDate(1);
  if(cadence==="week"||cadence==="fortnight")next.setUTCDate(next.getUTCDate()-(next.getUTCDay()+6)%7);
  if(+next<=+local){
    if(cadence==="month")next.setUTCMonth(next.getUTCMonth()+1);
    else next.setTime(+next+({hour:3600000,day,week:7*day,fortnight:14*day})[cadence]);
  }
  return beijingAt(next.toISOString().slice(0,10),next.toISOString().slice(11,16));
}

// Publication time is shown to the reader. Eligibility for the next issue starts at first availability.
function availableRows(member:string,id:string,start:Date,end:Date,initial:boolean,trial?:Parameters<typeof scoredPacks>[2]){
  return sql`SELECT * FROM (
      SELECT h.*,p.story_id,p.fact_id,coalesce('fact:'||p.fact_id::text,md5(regexp_replace(h.url,'^https?://arxiv[.]org/(abs|pdf)/([^?#]+?)(v[0-9]+)?([.]pdf)?([?#].*)?$','arxiv:\\2'))) AS fingerprint,
        CASE WHEN ${initial} THEN h.observed ELSE greatest(p.visible_after,p.discovered_at,h.observed) END AS available,
        p.backfill
      FROM (${scoredPacks(member,id,trial)}) h
      LEFT JOIN publications p ON h.record_key='p:'||p.article_id
      WHERE h.accepted
    ) matches WHERE available>${start} AND available<=${end} AND (${initial} OR NOT coalesce(backfill,false))
    `;
}
function candidates(member:string,id:string,start:Date,end:Date,initial:boolean,trial?:Parameters<typeof scoredPacks>[2]){
  return sql`SELECT DISTINCT ON(fingerprint) * FROM (${availableRows(member,id,start,end,initial,trial)}) matches
    WHERE NOT EXISTS(SELECT 1 FROM monitor_entries e WHERE e.member_id=${member} AND e.pack_id=${id} AND e.fingerprint=matches.fingerprint)
      AND NOT EXISTS(SELECT 1 FROM monitor_entries e WHERE e.member_id=${member} AND e.pack_id=${id} AND e.record_key=matches.record_key
        AND (matches.fact_id IS NULL OR e.story_id IS DISTINCT FROM matches.story_id OR e.revision>=matches.revision))
    ORDER BY fingerprint,revision DESC,available DESC,record_key`;
}
export async function deliveryPreview(member:string,id:string,days:number,trial?:Parameters<typeof scoredPacks>[2]){
  const end=new Date(),start=new Date(+end-days*day);
  return (await sql`SELECT count(*)::int AS hits,(array_agg(title ORDER BY available DESC))[1:5] AS samples
    FROM (${candidates(member,id,start,end,true,trial)}) q`)[0];
}
async function issue(tx:Tx,member:string,id:string,name:string,version:number,start:Date,end:Date,initial:boolean,review=false){
  const [row]=await tx`INSERT INTO monitor_editions(member_id,pack_id,pack_name,pack_version,initial,review,from_time,until_time,unread)
    VALUES(${member},${id},${name},${version},${initial},${review},${start},${end},${!initial&&!review}) RETURNING id`;
  const inserted=await tx`INSERT INTO monitor_entries(edition,member_id,pack_id,fingerprint,record_key,revision,received_at,story_id,is_update)
    SELECT ${row!.id},${member},${id},fingerprint,record_key,revision,available,story_id,
      (fact_id IS NOT NULL AND story_id IS NOT NULL AND EXISTS(
        SELECT 1 FROM monitor_entries prev WHERE prev.member_id=${member} AND prev.pack_id=${id}
          AND prev.story_id=q.story_id AND prev.fingerprint<>q.fingerprint))
    FROM (${candidates(member,id,start,end,initial)}) q ON CONFLICT DO NOTHING`;
  // Keep late syndications as additional evidence, even when no notification is needed.
  await tx`INSERT INTO monitor_citations(member_id,pack_id,fingerprint,record_key,revision)
    SELECT ${member},${id},e.fingerprint,q.record_key,q.revision
    FROM (${availableRows(member,id,start,end,initial)}) q JOIN monitor_entries e
      ON e.member_id=${member} AND e.pack_id=${id} AND e.fingerprint=q.fingerprint
    WHERE q.fact_id IS NOT NULL AND q.record_key<>e.record_key ON CONFLICT DO NOTHING`;
  if(!initial&&!review&&!inserted.count)await tx`DELETE FROM monitor_editions WHERE id=${row!.id}`;
  return {id:row!.id,hits:inserted.count};
}
export function startDelivery(member:string,id:string,s:Spec){
  return sql.begin(tx=>startDeliveryTx(tx,member,id,s));
}
export async function startDeliveryTx(tx:Tx,member:string,id:string,s:Spec){
    const [pack]=await tx`SELECT name,version FROM member_source_packs WHERE member_id=${member} AND id=${id} FOR UPDATE`;
    if(!pack||pack.version!==s.version)throw new Conflict("请刷新信源包后再创建");
    const end=new Date(),due=nextDelivery(end,s.cadence,s.hour,s.minute);
    const added=await tx`INSERT INTO pack_monitors(member_id,pack_id,cadence,at_hour,at_minute,lookback,cutoff,due)
      VALUES(${member},${id},${s.cadence},${s.hour},${s.minute},${s.days},${end},${due}) ON CONFLICT DO NOTHING`;
    if(!added.count)throw new Conflict("信源包已有监测任务");
    return issue(tx,member,id,pack.name,pack.version,new Date(+end-s.days*day),end,true);
}
export function changeDelivery(member:string,id:string,paused:boolean,review=false){
  return sql.begin(async tx=>{
    const [m]=await tx`SELECT t.*,p.name,p.version FROM pack_monitors t
      JOIN member_source_packs p ON p.id=t.pack_id AND p.member_id=t.member_id
      WHERE t.member_id=${member} AND t.pack_id=${id} FOR UPDATE OF p,t`;
    if(!m)return;
    if(m.paused===paused)return {paused};
    const now=new Date();
    if(paused){
      await tx`UPDATE pack_monitors SET paused=true,slept_at=${now} WHERE member_id=${member} AND pack_id=${id}`;
      return {paused};
    }
    // The optional review uses first availability, unlike the initial publication-time preview.
    const edition=review?await issue(tx,member,id,m.name,m.version,m.slept_at??m.cutoff,now,false,true):null;
    await tx`UPDATE pack_monitors SET paused=false,slept_at=NULL,unread_streak=0,unread_since=NULL,cutoff=${now},
      due=${nextDelivery(now,m.cadence,m.at_hour,m.at_minute)} WHERE member_id=${member} AND pack_id=${id}`;
    return {paused,edition:edition?.id};
  });
}
export async function dueDeliveries(now=new Date()){
  // Empty periods cannot grow a streak. Monthly tasks can sleep even between scheduled deliveries.
  await sql`UPDATE pack_monitors SET paused=true,slept_at=${now}
    WHERE NOT paused AND unread_streak>=3 AND unread_since<=${new Date(+now-7*day)}`;
  const due=await sql`SELECT member_id,pack_id FROM pack_monitors WHERE NOT paused AND due<=${now} ORDER BY due LIMIT 100`;
  for(const task of due)await sql.begin(async tx=>{
    const [m]=await tx`SELECT t.*,p.name,p.version FROM pack_monitors t JOIN member_source_packs p ON p.id=t.pack_id AND p.member_id=t.member_id
      JOIN team_members u ON u.id=t.member_id AND u.revoked_at IS NULL
      WHERE t.member_id=${task.member_id} AND t.pack_id=${task.pack_id} AND NOT t.paused AND t.due<=${now}
      FOR UPDATE OF p,t SKIP LOCKED`;
    if(!m)return;
    const {hits}=await issue(tx,m.member_id,m.pack_id,m.name,m.version,m.cutoff,m.due,false);
    await tx`UPDATE pack_monitors SET cutoff=due,
      unread_since=CASE WHEN ${hits}>0 THEN coalesce(unread_since,${now}) ELSE unread_since END,
      unread_streak=unread_streak+${hits?1:0},due=${nextDelivery(m.due,m.cadence,m.at_hour,m.at_minute)}
      WHERE member_id=${m.member_id} AND pack_id=${m.pack_id}`;
  });
}
export function markEditionRead(member:string,id:string){
  return sql.begin(async tx=>{
    const [edition]=await tx`UPDATE monitor_editions SET unread=false
      WHERE member_id=${member} AND id=${id} RETURNING id,pack_id,initial,review`;
    if(!edition)return;
    if(!edition.initial&&!edition.review){
      await tx`UPDATE pack_monitors SET unread_streak=0,unread_since=NULL
        WHERE member_id=${member} AND pack_id=${edition.pack_id}`;
    }
    return {id};
  });
}
export async function deliveries(member:string){
  const tasks=await sql`SELECT pack_id,cadence,at_hour,at_minute,due,paused FROM pack_monitors WHERE member_id=${member}`;
  const editions=await sql`SELECT e.id,e.pack_name,e.pack_id,e.initial,e.review,e.from_time,e.until_time,e.unread,e.pack_version,
      (SELECT count(*)::int FROM monitor_entries i WHERE i.edition=e.id) AS hits
    FROM monitor_editions e WHERE member_id=${member} ORDER BY until_time DESC LIMIT 200`;
  return {tasks,editions};
}
export async function readEdition(member:string,id:string,offset:number){
  // Always resolve public links again. A withdrawal or revoked private watch cannot leak via history.
  return sql`WITH originals AS (SELECT * FROM monitor_entries WHERE edition=${id} AND member_id=${member}),
    entries AS (
      SELECT fingerprint,record_key,received_at,revision,is_update,true AS main FROM originals
      UNION ALL
      SELECT o.fingerprint,c.record_key,o.received_at,c.revision,o.is_update,false FROM originals o
        JOIN monitor_citations c USING(member_id,pack_id,fingerprint)
    ), refs AS (
      SELECT p.title,p.url,s.name AS source,p.published_at AS published,e.received_at,p.revision<>e.revision AS revised,e.fingerprint,e.is_update,e.main
      FROM entries e JOIN publications p ON e.record_key='p:'||p.article_id JOIN sources s ON s.id=p.source_id
      WHERE s.enabled AND s.participation_mode='editorial' AND ${listedCondition(new Date())}
      UNION ALL
      SELECT h.title,h.url,h.source,h.published,e.received_at,h.revision<>e.revision,e.fingerprint,e.is_update,e.main
      FROM entries e JOIN (${individualHits(member,null)}) h ON e.record_key=h.record_key AND e.record_key LIKE 'w:%'
    ), ranked AS (
      SELECT *,row_number() OVER(PARTITION BY fingerprint ORDER BY main DESC,published DESC,url) AS rank FROM refs
    )
    SELECT r.*,(SELECT json_agg(json_build_object('url',s.url,'source',s.source) ORDER BY s.rank)
      FROM ranked s WHERE s.fingerprint=r.fingerprint AND s.rank>1 AND s.url<>r.url) AS citations
    FROM ranked r WHERE r.rank=1 ORDER BY received_at DESC,url,fingerprint LIMIT 51 OFFSET ${offset}`;
}

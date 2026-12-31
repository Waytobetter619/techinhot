import {sha256} from "../lib/ids.ts";
import {z} from "zod";
import {sql,type Tx} from "../db.ts";
import {Conflict} from "../audit.ts";
import {publicKnowledge} from "../publication/knowledge.ts";

const label=z.string().trim().min(1).max(80);
const key=z.string().trim().min(1).max(200);
const unique=(values:string[])=>[...new Set(values)];
const group=z.object({
  field:z.enum(["title","body","keywords","summary","author"]),
  mode:z.enum(["any","all","exclude"]),
  words:z.array(label).min(1).max(16).transform(unique)
}).strict();
const rules=z.array(group).max(12);
const settings=z.object({
  requests:z.array(z.uuid()).max(50).transform(unique).optional(),
  global:rules.optional(),
  overrides:z.array(z.object({
    id:key,tags:z.array(label).max(16).transform(unique),
    mode:z.enum(["inherit","stack","independent","off"]),rules
  }).strict()).max(300).optional()
}).strict();
export const packInput=z.object({
  settings:settings.optional(),
  name:label,full_feed:z.boolean().default(false),industry:label.nullable(),terms:z.array(label).max(24).transform(unique),
  sources:z.array(key).max(200).transform(unique),watches:z.array(z.uuid()).max(100).transform(unique),
  articles:z.array(key).max(100).transform(unique)
}).strict().refine(p=>p.terms.length+p.sources.length+p.watches.length+p.articles.length+(p.settings?.requests?.length??0)>0)
  .refine(p=>{
    const ids=p.settings?.overrides?.map(o=>o.id)??[];
    return new Set(ids).size===ids.length&&ids.every(id=>p.sources.includes(id)||p.watches.includes(id));
  },"请核对单源配置");
export const revision=z.object({version:z.number().int().positive()}).strict();

export async function packs(member:string){
  const items=await sql`SELECT id,name,industry,full_feed,terms,sources,watches::text[] AS watches,articles,version,settings,
      (SELECT jsonb_build_object('industry',sub.industry,'notice',sub.notice) FROM pack_subscriptions sub
       WHERE sub.member_id=p.member_id AND sub.pack_id=p.id) AS subscription
    FROM member_source_packs p WHERE member_id=${member} ORDER BY updated_at DESC,id`;
  const ids=unique(items.flatMap(p=>p.articles as string[]));
  return {items,news:ids.length?await packNews(ids):[]};
}

export function packNews(ids:string[]){
  return sql`SELECT article_id AS id,title,source_id,source FROM (${publicKnowledge()}) p
    WHERE article_id=ANY(${ids}::text[])`;
}

// Packs are private distribution filters. Never enqueue a collector or change a shared watch here.
export async function savePack(member:string,p:z.infer<typeof packInput>,edit?:{id:string;version:number;impact?:string;sync?:boolean}){
  return sql.begin(tx=>savePackTx(tx,member,p,edit));
}
export async function savePackTx(tx:Tx,member:string,p:z.infer<typeof packInput>,edit?:{id:string;version:number;impact?:string;sync?:boolean}){
    const [old]=edit?await tx`SELECT sources,watches::text[] AS watches,settings FROM member_source_packs WHERE member_id=${member} AND id=${edit.id}
      AND version=${edit.version} FOR UPDATE`:[];
    if(edit&&!old)throw new Conflict("信源包已变更或不存在，请刷新后重试");
    if(edit&&!edit.sync){
      await checkImpact(tx,member,edit.id,edit.impact);
      await tx`DELETE FROM pack_subscriptions WHERE member_id=${member} AND pack_id=${edit.id}`;
    }
    if(p.settings?.requests?.length){
      const waiting=await tx`SELECT id FROM source_requests WHERE member_id=${member} AND state='pending'
        AND id=ANY(${p.settings.requests}::uuid[]) ORDER BY id FOR SHARE`;
      if(waiting.length!==p.settings.requests.length)throw new Conflict("请求已变化，请刷新后选择已核验信源");
    }
    const sources=await tx`SELECT id FROM sources WHERE id=ANY(${p.sources}::text[])
      AND enabled AND participation_mode='editorial' FOR SHARE`;
    if(sources.length!==p.sources.length)throw new Conflict("请移除已下架的信源");
    const added=p.sources.filter(id=>!old?.sources.includes(id));
    const owned=await tx`SELECT id,source_id FROM member_watches WHERE member_id=${member}
      AND id=ANY(${p.watches}::uuid[]) AND kind IN ('address','source') FOR SHARE`;
    if(owned.length!==p.watches.length)throw new Conflict("只能加入本人已确认的有效信源");
    for(const watch of owned){
      if(watch.source_id&&!old?.watches.includes(watch.id))added.push(watch.source_id);
    }
    const [blocked]=await tx`SELECT name FROM source_candidates WHERE member_id=${member}
      AND source_id=ANY(${added}::text[]) AND decision!='approved' LIMIT 1 FOR SHARE`;
    if(blocked)throw new Conflict("请先在核验中心核验「"+blocked.name+"」");
    if(p.articles.length&&(await tx`SELECT article_id FROM (${publicKnowledge()}) k
      WHERE article_id=ANY(${p.articles}::text[])`).length!==p.articles.length)throw new Conflict("请移除不再公开的资讯");
    if(old&&p.settings===undefined&&Object.keys(old.settings).length)
      throw new Conflict("当前版本未提交筛选规则，请刷新后再编辑");
    if(edit)await archive(tx,member,edit.id,"edited");
    const config=tx.json(p.settings??{});
    const [row]=edit?await tx`UPDATE member_source_packs SET settings=${config},name=${p.name},full_feed=${p.full_feed},industry=${p.industry},
      terms=${p.terms},sources=${p.sources},watches=${p.watches}::uuid[],articles=${p.articles},version=version+1,updated_at=now()
      WHERE member_id=${member} AND id=${edit.id} RETURNING id,version`:
      await tx`INSERT INTO member_source_packs(member_id,settings,name,full_feed,industry,terms,sources,watches,articles)
      VALUES(${member},${config},${p.name},${p.full_feed},${p.industry},${p.terms},${p.sources},${p.watches}::uuid[],${p.articles}) RETURNING id,version`;
    await tx`UPDATE collection_plans p SET next_run=now() FROM member_watches w
      WHERE w.member_id=${member} AND w.id=ANY(${p.watches}::uuid[]) AND w.plan->>'collection'=p.id::text AND p.next_run IS NULL`;
    return row;
}

// Notes and versions must outlive a pack. The same row lock is acquired by savePackNote.
async function archive(tx:Tx,member:string,id:string,action:"edited"|"deleted"){
  await tx`INSERT INTO pack_history(member_id,pack_id,version,action,snapshot,notes)
    SELECT member_id,id,version,${action},to_jsonb(p)-'member_id',
      CASE WHEN ${action}='deleted' THEN coalesce((SELECT jsonb_agg(to_jsonb(n)-'member_id' ORDER BY day DESC,version DESC)
        FROM pack_notes n WHERE n.member_id=p.member_id AND n.pack_id=p.id),'[]'::jsonb) ELSE '[]'::jsonb END
    FROM member_source_packs p WHERE member_id=${member} AND id=${id}`;
}
export async function packImpact(member:string,id:string,db:Tx|typeof sql=sql){
  const [row]=await db`SELECT id,name,version,cardinality(watches) AS watches,
     EXISTS(SELECT FROM pack_monitors t WHERE t.member_id=p.member_id AND t.pack_id=p.id) AS monitoring,
     (SELECT count(*)::int FROM pack_notes n WHERE n.member_id=p.member_id AND n.pack_id=p.id) AS notes
    FROM member_source_packs p WHERE member_id=${member} AND id=${id}`;
  if(!row)return;
  const dependents=await db`SELECT id,name,kind,revision,cardinality(pack_ids)-1 AS remaining,paused
    FROM pack_dependents WHERE member_id=${member} AND ${id}::uuid=ANY(pack_ids) ORDER BY id`;
  return {...row,notes:row.notes,monitoring:row.monitoring,dependents,stamp:sha256(JSON.stringify([row,dependents]))};
}
async function checkImpact(tx:Tx,member:string,id:string,stamp?:string){
  const actual=await packImpact(member,id,tx);
  if(!actual||(stamp||actual.dependents.length)&&stamp!==actual.stamp)throw new Conflict("关联任务已变化，请重新核对影响");
  return actual;
}
export function deletePack(member:string,id:string,version:number,notes:number,monitoring=false,stamp?:string){
  return sql.begin(async tx=>{
    const [row]=await tx`SELECT version FROM member_source_packs WHERE member_id=${member} AND id=${id} FOR UPDATE`;
    if(!row)return null;
    const impact=await checkImpact(tx,member,id,stamp);
    if(row.version!==version||impact?.notes!==notes||impact.monitoring!==monitoring)
      throw new Conflict("信源包或笔记已变更，请重新查看影响");
    await tx`UPDATE pack_dependents SET pack_ids=array_remove(pack_ids,${id}::uuid),
      paused=paused OR cardinality(pack_ids)=1,revision=revision+1
      WHERE member_id=${member} AND ${id}::uuid=ANY(pack_ids)`;
    await archive(tx,member,id,"deleted");
    return (await tx`DELETE FROM member_source_packs WHERE member_id=${member} AND id=${id} RETURNING id`)[0];
  });
}
export async function shortlist(member:string){
  return sql`SELECT source_id FROM source_shortlist l JOIN sources s ON s.id=l.source_id
    WHERE l.member_id=${member} AND s.enabled AND s.participation_mode='editorial' ORDER BY l.created_at DESC`;
}
export async function markSource(member:string,id:string,save:boolean){
  if(save)await sql`INSERT INTO source_shortlist(member_id,source_id) SELECT ${member},id FROM sources
    WHERE id=${id} AND enabled AND participation_mode='editorial' ON CONFLICT DO NOTHING`;
  else await sql`DELETE FROM source_shortlist WHERE member_id=${member} AND source_id=${id}`;
  return shortlist(member);
}

// Restore the saved configuration only. Re-run normal ownership and eligibility checks,
// retain the live pack id and leave all previous versions, notes and delivery state alone.
export async function restorePack(member:string,id:string,version:number,from:number,impact?:string){
  return sql.begin(async tx=>{
    const [entry]=await tx`SELECT snapshot FROM pack_history WHERE member_id=${member} AND pack_id=${id}
      AND version=${from} AND action='edited'`;
    if(!entry)return null;
    const {name,full_feed,industry,terms,sources,watches,articles,settings}=entry.snapshot;
    const data=packInput.parse({name,full_feed,industry,terms,sources,watches,articles,settings});
    const result=await savePackTx(tx,member,data,{id,version,impact});
    await tx`UPDATE pack_history SET restored_from=${from}
      WHERE member_id=${member} AND pack_id=${id} AND version=${version}`;
    return result;
  });
}

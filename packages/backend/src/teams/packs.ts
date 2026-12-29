import {z} from "zod";
import {sql,type Tx} from "../db.ts";
import {Conflict} from "../audit.ts";
import {publicKnowledge} from "../publication/knowledge.ts";

const label=z.string().trim().min(1).max(80);
const key=z.string().trim().min(1).max(200);
const unique=(values:string[])=>[...new Set(values)];
export const packInput=z.object({
  name:label,full_feed:z.boolean().default(false),industry:label.nullable(),terms:z.array(label).max(24).transform(unique),
  sources:z.array(key).max(200).transform(unique),watches:z.array(z.uuid()).max(100).transform(unique),
  articles:z.array(key).max(100).transform(unique)
}).strict().refine(p=>p.terms.length+p.sources.length+p.watches.length+p.articles.length>0);
export const revision=z.object({version:z.number().int().positive()}).strict();

export async function packs(member:string){
  const items=await sql`SELECT id,name,industry,full_feed,terms,sources,watches::text[] AS watches,articles,version
    FROM member_source_packs WHERE member_id=${member} ORDER BY updated_at DESC,id`;
  const ids=unique(items.flatMap(p=>p.articles as string[]));
  return {items,news:ids.length?await packNews(ids):[]};
}

export function packNews(ids:string[]){
  return sql`SELECT article_id AS id,title,source_id,source FROM (${publicKnowledge()}) p
    WHERE article_id=ANY(${ids}::text[])`;
}

// Packs are private distribution filters. Never enqueue a collector or change a shared watch here.
export async function savePack(member:string,p:z.infer<typeof packInput>,edit?:{id:string;version:number}){
  return sql.begin(tx=>savePackTx(tx,member,p,edit));
}
export async function savePackTx(tx:Tx,member:string,p:z.infer<typeof packInput>,edit?:{id:string;version:number}){
    const [old]=edit?await tx`SELECT sources,watches::text[] AS watches FROM member_source_packs WHERE member_id=${member} AND id=${edit.id}
      AND version=${edit.version} FOR UPDATE`:[];
    if(edit&&!old)throw new Conflict("信源包已变更或不存在，请刷新后重试");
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
    const [row]=edit?await tx`UPDATE member_source_packs SET name=${p.name},full_feed=${p.full_feed},industry=${p.industry},
      terms=${p.terms},sources=${p.sources},watches=${p.watches}::uuid[],articles=${p.articles},version=version+1,updated_at=now()
      WHERE member_id=${member} AND id=${edit.id} RETURNING id,version`:
      await tx`INSERT INTO member_source_packs(member_id,name,full_feed,industry,terms,sources,watches,articles)
      VALUES(${member},${p.name},${p.full_feed},${p.industry},${p.terms},${p.sources},${p.watches}::uuid[],${p.articles}) RETURNING id,version`;
    await tx`UPDATE collection_plans p SET next_run=now() FROM member_watches w
      WHERE w.member_id=${member} AND w.id=ANY(${p.watches}::uuid[]) AND w.plan->>'collection'=p.id::text AND p.next_run IS NULL`;
    return row;
}

import {z} from "zod";
import {sql} from "../db.ts";
import {industryInputs} from "../publication/industry.ts";
import {materialScope,pool} from "../publication/monitor.ts";
import {industryVersion} from "./industry.ts";
import {featured} from "./lifecycle.ts";
import {catalogueSearch} from "./recommendations.ts";

export const searchInput=z.object({
  q:z.string().trim().min(1).max(80).regex(/^[^\0]+$/),scope:z.enum(["all","mine","task"]).default("all"),task:z.uuid().optional(),
  days:z.coerce.number().int().min(0).max(3650).default(0),source:z.string().max(200).default(""),
  order:z.enum(["match","new"]).default("match"),library:z.union([z.enum(["all","public","mine"]),z.uuid()]).default("all"),
  offset:z.coerce.number().int().min(0).max(100000).default(0),section:z.enum(["news","knowledge","market","all"]).default("all")
}).strict().refine(i=>i.scope!=="task"||!!i.task);
type Search=z.infer<typeof searchInput>;
async function news(member:string,i:Search){
  const term=i.q.toLowerCase();
  const scope=i.scope==="all"?sql`true`:i.scope==="mine"?materialScope(member,"personal"):
    sql`EXISTS(SELECT FROM monitor_entries e WHERE e.member_id=${member} AND e.pack_id=${i.task!} AND e.record_key=s.record_key)`;
  const [result]=await sql`WITH hits AS (
      SELECT s.title,s.url,s.summary,s.source,s.observed,s.record_key,
        CASE WHEN lower(s.title)=${term} THEN 3 WHEN position(${term} in lower(s.title))>0 THEN 2 ELSE 1 END AS score
      FROM (${industryInputs(member)}) s
      WHERE ${scope} AND position(${term} in lower(concat_ws(' ',s.title,s.summary,s.source)))>0
        AND (${i.days}::int=0 OR observed>=${new Date(Date.now()-i.days*86400000)})
    ), filtered AS (SELECT * FROM hits WHERE ${i.source}='' OR source=${i.source})
    SELECT (SELECT array_agg(DISTINCT source ORDER BY source) FROM hits) AS sources,
      (SELECT count(*)::int FROM filtered) AS total,(SELECT json_agg(t) FROM (
        SELECT * FROM filtered ORDER BY ${i.order==="match"?sql`score DESC,`:sql``} observed DESC,record_key LIMIT 24 OFFSET ${i.offset}
      ) t) AS items`;
  return result;
}
async function knowledge(member:string,i:Search){
  const term=i.q.toLowerCase();
  const libs=await sql`SELECT id,name FROM pack_dependents WHERE member_id=${member} AND kind='library' ORDER BY name`;
  const where=i.library==="all"?sql`true`:i.library==="public"?sql`s.watch_id IS NULL`:
    i.library==="mine"?sql`(s.watch_id IS NOT NULL OR owned.record_key IS NOT NULL)`:sql`owned.record_key IS NOT NULL`;
  const [result]=await sql`WITH owned AS (
    SELECT DISTINCT r.record_key FROM pack_outputs o JOIN pack_dependents d ON d.id=o.dependent_id
      CROSS JOIN LATERAL jsonb_to_recordset(o.records) r(record_key text)
      WHERE o.member_id=${member} AND d.kind='library' AND (${i.library==="mine"||i.library==="all"} OR d.id::text=${i.library})
    ), docs AS (
      SELECT s.*,owned.record_key IS NOT NULL AS saved FROM (${industryInputs(member)}) s
      LEFT JOIN owned USING(record_key) WHERE ${where}
    ), entities AS (
      SELECT DISTINCT ON (e.entity_key) e.name AS title,e.kind AS source,s.title AS summary,s.url,s.observed,
        e.entity_key AS key,CASE WHEN lower(e.name)=${term} THEN 3 ELSE 2 END AS score
      FROM docs s JOIN industry_documents d USING(record_key) JOIN industry_entities e USING(record_key)
      WHERE s.digest=d.digest AND s.revision=d.revision AND d.extractor=${industryVersion}
        AND position(${term} in lower(concat_ws(' ',e.name,array_to_string(e.aliases,' '))))>0
      ORDER BY e.entity_key,s.observed DESC,s.record_key
    ), hits AS (
      SELECT * FROM entities UNION ALL
      SELECT title,source,summary,url,observed,NULL,1 FROM docs
      WHERE saved AND position(${term} in lower(concat_ws(' ',title,summary)))>0
    ) SELECT count(*)::int total,(SELECT json_agg(t) FROM (
      SELECT * FROM hits ORDER BY score DESC,observed DESC,title,url LIMIT 24 OFFSET ${i.offset}) t) items FROM hits`;
  return {...result,libs};
}
async function market(member:string,i:Search){
  const [presets,saved,sources,recs]=await Promise.all([featured(),
    sql`SELECT id,name,sources,terms,industry,settings FROM member_source_packs WHERE member_id=${member}`,pool(),catalogueSearch(member,i.q)]);
  const term=i.q.toLowerCase();
  const score=(name:string,tags:string[])=>name.toLowerCase()===term?100:name.toLowerCase().includes(term)?90:
    tags.some(t=>t.toLowerCase().includes(term))?70:0;
  const labels=new Map(sources.map(s=>[s.id,s.name]));
  const packs=[...presets.map(p=>({...p,id:"",settings:{overrides:[]}})),...saved.map(p=>({...p,key:"",id:p.id,name:p.name,sources:p.sources,terms:p.terms,settings:p.settings,industry:p.industry}))]
    .map(p=>{
      const tags:string[]=[...new Set<string>([p.industry,...p.terms,...(p.settings?.overrides??[]).flatMap((o:{tags:string[]})=>o.tags)].filter(Boolean))];
      const names=p.sources.map((id:string)=>labels.get(id)).filter(Boolean);
      return {title:p.name,id:p.id,key:p.key,tags,summary:names.join("、"),score:score(p.name,[...tags,...names])};
    }).filter(p=>p.score).sort((a,b)=>b.score-a.score||a.title.localeCompare(b.title));
  const list=sources.flatMap(s=>{
    const tags=[...s.industries,...s.topics],match=score(s.name,tags),rec=recs.find(r=>r.id===s.id);
    if(!rec&&!match)return [];
    return [{id:s.id,title:s.name,tags,score:rec?.score??null,summary:rec?.reason??tags.join("、"),
      source:match?"模糊匹配":"AI 推荐",rank:Math.max(match,rec?.score??0),examples:rec?.examples}];
  }).sort((a,b)=>b.rank-a.rank||a.title.localeCompare(b.title));
  return {packs,sources:list};
}
export async function unifiedSearch(member:string,i:Search){
  const include=(key:string)=>i.section==="all"||i.section===key;
  const [articles,entries,inventory]=await Promise.all([
    include("news")?news(member,i):null,include("knowledge")?knowledge(member,i):null,include("market")?market(member,i):null]);
  return {news:articles,knowledge:entries,market:inventory};
}

export const forgetInput=z.union([
  z.object({clear:z.literal(true)}).strict(),
  z.object({remove:z.string().trim().min(1).max(80).regex(/^[^\0]+$/)}).strict()
]);
export async function searchHistory(member:string){
  const [row]=await sql`SELECT terms FROM member_search_history WHERE member_id=${member}`;
  return row?.terms??[];
}
export async function forgetSearch(member:string,input:z.infer<typeof forgetInput>){
  if("clear" in input){
    await sql`DELETE FROM member_search_history WHERE member_id=${member}`;
    return [];
  }
  const [row]=await sql`UPDATE member_search_history SET terms=array_remove(terms,${input.remove}::text)
    WHERE member_id=${member} RETURNING terms`;
  return row?.terms??[];
}

export async function workspaceQuery(member:string,i:Search){
  const result=await unifiedSearch(member,i);
  // Page requests and individual column filters are not new searches.
  if(i.section==="all"&&!i.offset){
    await sql`INSERT INTO member_search_history AS h(member_id,terms) VALUES(${member},ARRAY[${i.q}::text])
      ON CONFLICT (member_id) DO UPDATE SET terms=
        (excluded.terms || array_remove(h.terms,excluded.terms[1]))[1:10]`;
  }
  return result;
}

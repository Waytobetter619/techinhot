import {materialScope} from "../publication/monitor.ts";
import {z} from "zod";
import {sql} from "../db.ts";
import {industryInputs} from "../publication/industry.ts";
import {industryVersion} from "./industry.ts";
import {sha256} from "../lib/ids.ts";
import {identityKeyForUrl} from "../lib/url.ts";
import {catalog,methodBoard} from "../research/methods.ts";

type Node={key:string;name:string;kind:string;aliases:string[]};
type Event={id:string;actor:string|null;keys:string[];partners:string[];stage:string;status:string;quote:string;category:string};
type RecordRow={commit?:string;record_key:string;digest:string;revision:number;observed:Date;url:string;title:string;source:string;
  personal:boolean;nodes:Node[];events:Event[]};
type Edge={key:string;name:string;kind:string;relation:string};
type Citation={commit?:string;id:string;digest:string;at:string;source:string;url:string;title:string;personal:boolean;
  events:{id:string;stage:string;status:string;quote:string;role:string}[];edges:Edge[];links:{title:string;url:string}[]};
type Page=Node&{docs:Citation[]};

// Only published evidence is compiled in the background. Private overlays are
// projected on demand using the requesting account's live watch ownership.
async function graph(member?:string,scope="public",pack?:string){
  const records=await sql<RecordRow[]>`WITH live AS (
    SELECT (SELECT raw#>>'{githubRelease,commit}' FROM articles WHERE id=s.article_id) AS commit,s.record_key,s.digest,s.revision,s.observed,s.url,s.title,s.source,s.watch_id IS NOT NULL AS personal
    FROM (${industryInputs(member)}) s JOIN industry_documents d USING(record_key)
    WHERE s.digest=d.digest AND d.revision=s.revision AND d.extractor=${industryVersion}
      AND ${materialScope(member,scope,pack)}
  ) SELECT l.*,
    coalesce((SELECT jsonb_agg(jsonb_build_object('name',i.name,'key',i.entity_key,'kind',i.kind,'aliases',i.aliases)
      ORDER BY i.entity_key) FROM industry_entities i WHERE i.record_key=l.record_key),'[]') AS nodes,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.event_key,'keys',e.entity_keys,'actor',e.actor_key,
      'partners',coalesce(e.details->'partners','[]'),'category',e.category,'stage',e.stage,'status',e.status,'quote',e.quote)
      ORDER BY e.event_key) FROM industry_events e WHERE e.record_key=l.record_key),'[]') AS events
    FROM live l ORDER BY l.observed DESC,l.record_key`;
  const profiles=await catalog();
  const methods=await methodBoard(profiles,true);
  const articles=new Map(records.map(d=>[d.record_key,d]));
  const links=new Map<string,Citation["links"]>();
  function research(id:string,key:string,relation:string){
    const row=articles.get("p:"+id),p=profiles.get(key);
    if(!row||!p)return;
    const paper="论文:"+p.paper,repo="仓库:"+p.repo;
    row.nodes.push({key:paper,name:p.title,kind:"论文",aliases:[p.paper]},{key:repo,name:p.repo,kind:"开源项目",aliases:[p.repo.split("/")[1]!]});
    row.events.push({id:sha256(key+relation),keys:[paper,repo],actor:null,partners:[],stage:relation,
      category:"科研动态",status:relation,quote:row.title});
    links.set(row.record_key,[...links.get(row.record_key)??[],{title:p.paper,url:"https://arxiv.org/abs/"+p.paper},
      {title:p.repo,url:"https://github.com/"+p.repo+(p.sha?"/tree/"+p.sha:"")}]);
  }
  for(const p of profiles.values())research(p.source.split(":")[0]!,p.key,p.cited?"新闻引用论文，论文列出仓库":p.sha?"明确引用":"论文提及仓库");
  for(const m of methods)research(m.article,m.profile,m.relation==="method"?"方法相关，未证实采用":"相邻技术，未证实采用");
  const pages=new Map<string,Page>();
  for(const d of records){
    const nodes=new Map(d.nodes.map(n=>[n.key,n]));
    for(const e of d.events){
      const key="专题:"+e.category;
      nodes.set(key,{key,name:e.category,kind:"专题",aliases:[]});
      e.keys.push(key);
    }
    for(const n of nodes.values()){
      const page=pages.get(n.key)??{...n,docs:[] as Citation[]};
      page.aliases=[...new Set([...page.aliases,...n.aliases])];
      const edges=new Map<string,Edge>();
      const events=d.events.filter(e=>e.keys.includes(n.key)).map(e=>{
        const role=(k:string)=>k===e.actor?"主体":e.partners.includes(k)?"合作方线索":k.startsWith("专题:")?"事件分类":"事件提及";
        for(const key of e.keys){
          const other=nodes.get(key);
          if(!other||key===n.key)continue;
          const relation=e.category==="科研动态"?e.stage:role(key)+" · "+e.stage+" · "+e.status;
          edges.set(key+relation,{key,name:other.name,kind:other.kind,relation});
        }
        return {id:e.id,stage:e.stage,status:e.status,quote:e.quote,role:role(n.key)};
      });
      for(const other of nodes.values())if(other.key!==n.key&&![...edges.values()].some(e=>e.key===other.key))
        edges.set(other.key,{key:other.key,name:other.name,kind:other.kind,relation:"同文提及"});
      const id=sha256(d.record_key);
      const digest=sha256(JSON.stringify([d.digest,d.revision,events,[...edges],links.get(d.record_key)]));
      page.docs.push({id,digest,commit:d.commit,at:d.observed.toISOString(),source:d.source,url:d.url,title:d.title,
        personal:d.personal,events,edges:[...edges.values()],links:links.get(d.record_key)??[]});
      pages.set(n.key,page);
    }
  }
  return pages;
}

const edition=(p:Page)=>{
  const evidence=p.docs.map(({id,digest})=>({id,digest}));
  return {subject:p.key,version:sha256(JSON.stringify(evidence)),evidence};
};
// Append only changed pages. Persist fingerprints instead of snapshots of
// licensed text. Every citation and backlink is hydrated from the live graph.
export async function compileAtlas(){
  if(process.env.COLLECT_ENABLED!=="true")return;
  const pages=await graph();
  const changed=await sql.begin(async tx=>{
    await tx`SELECT pg_advisory_xact_lock(hashtext('wiki-editions'))`;
    const prev=await tx`SELECT DISTINCT ON(subject) subject,version FROM atlas_editions ORDER BY subject,id DESC`;
    const prior=new Map(prev.map(p=>[p.subject,p.version]));
    const changes=[...pages.values()].map(edition).filter(row=>prior.get(row.subject)!==row.version);
    for(const [key,version] of prior)if(version&&!pages.has(key))changes.push({subject:key,version:"",evidence:[]});
    if(changes.length)await tx`INSERT INTO atlas_editions(subject,version,evidence)
      SELECT * FROM jsonb_to_recordset(${tx.json(changes)}::jsonb) AS r(subject text,version text,evidence jsonb)`;
    return {pages:pages.size,changed:changes.length};
  });
  return changed;
}

export const atlasQuery=z.object({question:z.string().trim().max(300).optional(),q:z.string().trim().max(120).default(""),key:z.string().max(400).default(""),
  pack:z.uuid().optional(),scope:z.enum(["public","personal","address","all"]).default("public"),via:z.string().max(400).default(""),
  kind:z.string().max(24).default(""),offset:z.coerce.number().int().min(0).max(100000).default(0)});
export async function atlas(member:string,input:z.infer<typeof atlasQuery>){
  const pages=await graph(member,input.scope,input.pack);
  const question=input.question?.toLowerCase();
  const terms=question?[...new Set([...pages.values()].flatMap(p=>[p.name,...p.aliases]))]
    .map(t=>t.trim().toLowerCase()).filter(t=>{
      if(t.length<2||!question.includes(t))return false;
      if(!/^[a-z0-9]+$/i.test(t))return true;
      return question.split(/[^a-z0-9]+/).includes(t);
    }).sort((a,b)=>b.length-a.length):[];
  const query=question?(terms[0]??question):input.q.toLowerCase();
  const matches=[...pages.values()].filter(n=>(!input.kind||input.kind===n.kind)&&
    [n.name,...n.aliases].some(a=>a.toLowerCase().includes(query))).sort((a,b)=>
      Number([b.name,...b.aliases].some(v=>v.toLowerCase()===query))-Number([a.name,...a.aliases].some(v=>v.toLowerCase()===query))||b.docs.length-a.docs.length||a.key.localeCompare(b.key));
  const list=matches.slice(0,60).map(n=>({key:n.key,name:n.name,kind:n.kind,count:n.docs.length}));
  const p=input.key?pages.get(input.key):matches[0];
  const kinds=[...new Set([...pages.values()].map(n=>n.kind))].sort();
  const gap={list,kinds,total:matches.length,page:null};
  const actions=[/出口|export/i,/交付|deliver/i,/量产|mass production/i,/收购|acqui[rs]/i,/裁员|layoff/i,/禁令|禁运|禁止|\bban\b/i,/许可|licen[sc]/i,/融资|funding/i]
    .filter(re=>re.test(question??""));
  const qualifies=(d:Citation)=>!actions.length||[d.title,...d.events.map(e=>e.quote)].some(text=>actions.every(re=>re.test(text)));
  if(question&&/对比|区别|比较|差异|相比|versus|\bvs\b/i.test(question)){
    const subjects=new Map<string,Page>();
    for(const name of terms.filter(x=>!terms.some(t=>t!==x&&t.includes(x)))){
      const side=[...pages.values()].filter(n=>[n.name,...n.aliases].some(v=>v.toLowerCase()===name))
        .sort((a,b)=>b.docs.length-a.docs.length)[0];
      if(side&&side.docs.some(qualifies))subjects.set(side.key,side);
    }
    return {...gap,comparison:[...subjects.values()].slice(0,4).map(n=>({name:n.name,docs:n.docs.filter(qualifies).slice(0,4)
      .map(({title,url,at,source})=>({title,url,at,source}))}))};
  }
  if(!p)return gap;
  const history=input.scope==="public"?await sql`SELECT id,version,evidence,created_at FROM atlas_editions
    WHERE subject=${p.key} ORDER BY id DESC LIMIT 6`:[];
  const current=edition(p),synced=current.version===history[0]?.version;
  const prev=history[synced?1:0]?.evidence??[];
  const before=new Map<string,string>(prev.map((e:{id:string;digest:string})=>[e.id,e.digest]));
  const seen=new Set<string>(),related=new Map<string,Edge&{count:number}>();
  const docs=p.docs.filter(qualifies).filter(d=>{
    const key=d.commit??identityKeyForUrl(d.url)??d.url;
    if(seen.has(key))return false;
    seen.add(key);
    const counted=new Set<string>();
    for(const edge of d.edges){
      const r=related.get(edge.key)??{...edge,count:0};
      if(!counted.has(edge.key))r.count++;
      counted.add(edge.key);
      if(r.relation!==edge.relation)r.relation="多种关系，查看原文";
      related.set(edge.key,r);
    }
    return !input.via||d.edges.some(e=>e.key===input.via);
  });
  if(question&&!docs.length)return gap;
  const citations=docs.slice(input.offset,input.offset+20).map(d=>({...d,change:!history.length?"":!before.has(d.id)?"新增":
    before.get(d.id)!==d.digest?"修订":""}));
  const issues=docs.filter(d=>d.events.some(e=>["否认或未实现","中止或延期","待核实"].includes(e.status)));
  const plans=docs.filter(d=>d.events.some(e=>e.status==="计划或预期"));
  const domains=new Set(docs.map(d=>{try{return new URL(d.url).hostname.replace(/^www\./,"");}catch{return "";}}).filter(Boolean));
  const highlights=[...new Set([docs[0],issues[0],plans[0]])].filter((d):d is Citation=>!!d).map(d=>({
    title:d.title,url:d.url,at:d.at,source:d.source,qualifier:d.events.map(e=>e.status).join(" · ")||"同文提及"}));
  // Summarize separate claims by role and status. A plan and a later
  // delivery in the same category are not necessarily the same transaction.
  const groups=new Map<string,{stage:string;role:string;status:string;citations:Citation[]}>();
  for(const d of docs)for(const e of d.events){
    const key=JSON.stringify([e.stage,e.role,e.status]);
    const group=groups.get(key)??{stage:e.stage,role:e.role,status:e.status,citations:[]};
    if(group.citations.at(-1)!==d)group.citations.push(d);
    groups.set(key,group);
  }
  const sections=[...groups.values()].sort((a,b)=>b.citations.length-a.citations.length)
    .map(g=>{
      const recent=g.citations[0]!,earliest=g.citations.at(-1)!;
      const evidence=[...new Set([recent,earliest])].map(d=>({url:d.url,title:d.title,at:d.at,
        quote:d.events.find(e=>e.stage===g.stage&&e.role===g.role&&e.status===g.status)!.quote}));
      return {role:g.role,stage:g.stage,status:g.status,count:g.citations.length,evidence};
    });
  const summary=[p.name+" 关联 "+docs.length+" 篇材料，来自 "+domains.size+" 个域名。",
    plans.length?"其中 "+plans.length+" 篇涉及计划或预期，需跟踪兑现。":"",
    issues.length?"有 "+issues.length+" 篇涉及否认、变动或待核实信息，建议优先复核。":"",
    domains.size<2?"缺少跨域交叉证据。":"多域名仍可能转载相同材料。"].join("");
  return {list,kinds,total:matches.length,page:{key:p.key,name:p.name,kind:p.kind,aliases:p.aliases,summary,highlights,sections,
    docs:citations,count:docs.length,synced,version:current.version,removed:prev.filter((e:{id:string})=>!current.evidence.some(c=>c.id===e.id)).length,
    related:[...related.values()].sort((a,b)=>b.count-a.count),
    history:history.map(h=>({id:h.id,at:h.created_at,count:h.evidence.length}))}};
}

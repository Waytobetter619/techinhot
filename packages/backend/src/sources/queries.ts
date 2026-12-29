import {z} from "zod";
import {load} from "cheerio";
import {guardedFetch,requireOk} from "../lib/http-fetch.ts";
import {sha256} from "../lib/ids.ts";
import {Conflict} from "../audit.ts";
import {repoPattern} from "../research/public-signals.ts";

export const day=86400000;
export const date=(ms:number)=>new Date(ms).toISOString().slice(0,10);
const atom=z.object({field:z.string().max(40),op:z.enum(["eq","contains","gte","lte"]),value:z.string().trim().min(1).max(100)}).strict();
type Atom=z.infer<typeof atom>;
export type Tree=Atom|{op:"AND"|"OR"|"NOT";children:Tree[]};
const tree:z.ZodType<Tree>=z.lazy(()=>z.union([atom,z.object({op:z.enum(["AND","OR","NOT"]),children:z.array(tree).min(1).max(12)}).strict()]));
export const queryInput=z.object({
  operation:z.enum(["Q02","Q04","D17"]),from:z.iso.date().min(10),through:z.iso.date().optional(),
  clock:z.enum(["created","pushed"]).default("created"),hours:z.int().min(1).max(168).default(24),
  share:z.boolean().default(false),where:tree
}).strict().refine(q=>q.from>="1991-01-01"&&q.from<=date(Date.now())&&(!q.through||q.through>=q.from&&q.through<=date(Date.now())));
export type Query=z.infer<typeof queryInput>;
export function canonical(value:unknown):string{
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  if(value&&typeof value==="object")return "{"+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+":"+canonical(v)).join(",")+"}";
  return JSON.stringify(value);
}
const field=(type:string,operators:string[],alias:string,unit="",values:string[]=[])=>({type,operators,alias,unit,values});
const text=field("text",["contains"],"文本");
const exact=(label:string)=>field("string",["eq"],label);
const dt=field("date",["gte","lte","eq"],"日期","UTC 日");
const common={local:{title:text,excerpt:text},derived:["关联性","商业化成熟度"],version:1,verified:"2026-12-29"};
export const schemas={
 Q02:{...common,remote:{all:text,ti:text,au:text,cat:exact("学科"),id:exact("论文 ID"),submittedDate:dt},
  returns:["id","version","published","updated","title","excerpt","categories","authors","url"]},
 Q04:{...common,remote:{keyword:text,org:exact("组织"),language:exact("语言"),topic:exact("主题"),stars:field("integer",["gte","lte","eq"],"收藏数","个"),created:dt,pushed:dt},
  returns:["id","title","excerpt","url","org","stars","language","topics","created","pushed"]},
 D17:{...common,remote:{repo:exact("仓库"),committed:dt},returns:["id","title","excerpt","url","published"]}
};
export type Window={lo:number;hi:number;page:number};
export type Entry={id:string;title:string;url:string;excerpt:string;published:string;version?:number;[k:string]:string|number|string[]|null|undefined};
const ranges=["created","pushed","submittedDate","committed"];
export function compile(q:Query,allowed?:string[]){
  const schema=schemas[q.operation], ar=q.operation==="Q02",repo=q.operation==="D17";
  const clock=repo?"committed":ar?"submittedDate":q.clock;
  const remote:string[]=[],local:string[]=[],derived:string[]=[],unsupported:string[]=[],used=new Set([clock]);
  const args:string[]=[],seen=new Set<string>();
  let id="",repository="",count=0;
  const bounds:Record<string,[string,string]>={[clock]:[q.from,q.through??""]};
  // Only push predicates in a conjunction. Disjunction/negation on returned text is evaluated as a whole.
  function visit(t:Tree,depth=0,nested=false):void{
    if(++count>40||depth>6)throw new Conflict("条件层级或数量过多");
    if("children" in t){
      if(t.op==="NOT"&&t.children.length!==1)unsupported.push("NOT 只接受一个条件");
      for(const c of t.children)visit(c,depth+1,nested||t.op!=="AND");
      return;
    }
    const {field:f,value:v,op}=t,label=f+" "+op+" "+v;
    used.add(f);
    if(schema.derived.includes(f)){derived.push(label);unsupported.push(label);return;}
    if((f==="title"||f==="excerpt")&&op==="contains"){local.push(label);return;}
    const def=(schema.remote as Record<string,ReturnType<typeof field>>)[f];
    if(nested||!Object.hasOwn(schema.remote,f)||!def?.operators.includes(op)){unsupported.push(label);return;}
    if(!ranges.includes(f)&&seen.has(f)){unsupported.push("请勿重复指定 "+f);return;}
    seen.add(f);
    const sign=op==="gte"?">=":op==="lte"?"<=":"";
    if(ranges.includes(f)){
      if(!z.iso.date().safeParse(v).success){unsupported.push(label);return;}
      const range=bounds[f]??=["",""];
      if(op!=="lte"&&v>range[0])range[0]=v;
      if(op!=="gte"&&(!range[1]||range[1]>v))range[1]=v;
    }else if(f==="repo"&&repoPattern.test(v)&&!v.endsWith("/..")&&!v.endsWith("/.")&&!repository)repository=v.toLowerCase();
    else if(f==="id"&&/^(?:\d{4}\.\d{4,5}|[a-z-]+\/\d{7})$/i.test(v)&&!id)id=v;
    else if(f==="stars"&&/^\d{1,9}$/.test(v))args.push("stars:"+sign+Number(v));
    else if(f==="cat"&&/^[a-z0-9.-]+$/i.test(v))args.push("cat:"+v);
    else if(["au","ti","all","keyword"].includes(f)&&/^[\p{L}\p{N} +._#-]+$/u.test(v))args.push((ar?f+":":"")+'"'+v+'"');
    else if(["language","topic","org"].includes(f)&&/^[\p{L}\p{N}+#._-]+$/u.test(v))args.push(f+":"+v.toLowerCase());
    else {unsupported.push(label);return;}
    remote.push(label);
  }
  visit(q.where);
  for(const [k,[lo,hi]] of Object.entries(bounds)){
    if(lo&&hi&&lo>hi)unsupported.push(k+" 时间无交集");
    if(k!==clock)args.push(k+":"+(lo||"*")+".."+(hi||"*"));
  }
  if(repo&&!repository||ar&&!!id&&args.length>0||!repo&&!args.length&&!id)unsupported.push("请指定有效范围，论文 ID 需单独查询");
  if(args.join(" ").length>185&&!ar)unsupported.push("检索表达式过长");
  if(allowed)for(const k of used)if(!allowed.includes(k))unsupported.push("未授权字段 "+k);
  const [start,end]=bounds[clock]!;
  remote.unshift(clock+" "+start+" … "+(end||"今天"));
  const contract=sha256(canonical([schema,allowed?.slice().sort()??null]));
  const fingerprint=sha256(canonical([q.operation,contract,clock,bounds,id,repository,args.sort(),q.hours,local.length?q.where:null]));
  const explain={remote,local,derived,unsupported,contract,tree:q.where};
  const size=ar?50:100;
  function request({lo,hi,page}:Window){
    if(unsupported.length)throw new Conflict(unsupported.join("、"));
    const u=new URL(ar?"https://export.arxiv.org/api/query":repo?"https://api.github.com/repos/"+repository+"/commits":"https://api.github.com/search/repositories");
    const a=date(lo),b=date(hi);
    u.search=new URLSearchParams(ar?id?{id_list:id}:{search_query:[...args,"submittedDate:["+a.replaceAll("-","")+"0000 TO "+b.replaceAll("-","")+"2359]"].join(" AND "),sortBy:"submittedDate",sortOrder:"ascending",start:String(page*size),max_results:String(size)}
      :repo?{since:a+"T00:00:00Z",until:b+"T23:59:59Z",page:String(page+1),per_page:String(size)}
      :{q:[...args,clock+":"+a+".."+b].join(" "),sort:"updated",order:"asc",page:String(page+1),per_page:String(size)}).toString();
    return u;
  }
  function matches(t:Tree,r:Entry):boolean{
    if("children" in t)return t.op==="AND"?t.children.every(c=>matches(c,r)):t.op==="OR"?t.children.some(c=>matches(c,r)):!matches(t.children[0]!,r);
    const v=t.value.toLowerCase(),f=t.field;
    if(f==="title"||f==="excerpt")return r[f].toLowerCase().includes(v);
    if(f==="stars")return t.op==="gte"?Number(r.stars)>=+v:t.op==="lte"?Number(r.stars)<=+v:Number(r.stars)===+v;
    if(f==="org"||f==="language")return String(r[f]??"").toLowerCase()===v;
    if(f==="topic")return (r.topics as string[]).includes(v);
    if(ranges.includes(f))return compareDate(String(r[f]??r.published),bounds[f]!);
    return true;
  }
  return {explain,fingerprint,contract,start,end,clock,request,size,id,repository,matches:(r:Entry,w:Window)=>
    compareDate(String(r[clock]??r.published),[date(w.lo),date(w.hi)])&&matches(q.where,r)};
}
function compareDate(iso:string,[a,b]:[string,string]){
  const d=iso.slice(0,10);
  return (!a||d>=a)&&(!b||d<=b);
}
export async function readPublic(url:URL){
  const response=await guardedFetch(url.href,{maxBytes:6000000,timeoutMs:22000,maxRedirects:0});
  if(response.status===404)throw new Conflict("资源不存在、已删除或无权访问");
  if([403,429].includes(response.status))throw new Conflict("上游限流或未授权");
  return requireOk(response).text();
}
const iso=(s:string)=>new Date(s).toISOString();
export function parsePage(op:Query["operation"],body:string){
  const items:Entry[]=[];
  let total:number|null=null,incomplete=false;
  if(op==="Q02"){
    const $=load(body,{xml:true});
    const n=$("feed").children().filter((_,e)=>e.tagName.endsWith(":totalResults")).text();
    if(!/^\d+$/.test(n))throw new Error("invalid Atom");
    total=Number(n);
    $("entry").each((_,el)=>{
      const get=(k:string)=>$(el).children(k).text().trim().replace(/\s+/g," ");
      const m=/^https?:\/\/arxiv.org\/abs\/(.+?)v(\d+)$/.exec(get("id"));
      if(!m)throw new Error("invalid arXiv ID");
      items.push({id:"arxiv:"+m[1],version:Number(m[2]),url:"https://arxiv.org/abs/"+m[1],title:get("title"),excerpt:get("summary"),published:iso(get("published")),updated:iso(get("updated")),authors:$(el).find("author name").map((_,a)=>$(a).text()).get(),categories:$(el).find("category").map((_,a)=>$(a).attr("term")).get()});
    });
  }else if(op==="Q04"){
    const data=JSON.parse(body);
    total=z.int().nonnegative().parse(data.total_count);
    incomplete=data.incomplete_results!==false;
    for(const r of data.items)items.push({id:"github:"+z.int().parse(r.id),title:r.full_name,url:r.html_url,excerpt:r.description??"",published:iso(r.created_at),created:iso(r.created_at),pushed:r.pushed_at?iso(r.pushed_at):null,org:r.owner.login,language:r.language,stars:z.int().parse(r.stargazers_count),topics:r.topics??[]});
  }else{
    for(const r of JSON.parse(body))items.push({id:"commit:"+r.sha,title:r.commit.message.split("\n")[0],url:r.html_url,excerpt:r.commit.message.slice(0,2000),published:iso(r.commit.committer.date)});
  }
  if(items.some(r=>!r.title||typeof r.excerpt!=="string"||!/^https:\/\/(github\.com|arxiv\.org)\//.test(r.url)))throw new Error("invalid entry");
  return {items,total,incomplete};
}

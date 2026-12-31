import {chatJson} from "../providers/llm.ts";
import {completeReceipt} from "../providers/receipts.ts";
import {config} from "../config.ts";
import {teamBilling} from "./budget.ts";
import {capabilities} from "./demand.ts";
import {z} from "zod";
import {sql} from "../db.ts";
import {sha256} from "../lib/ids.ts";
import {canonical,type Query,type Entry,type Tree,date} from "../sources/queries.ts";
import {explain} from "../sources/plans.ts";
import {sourceInput,type TeamMember} from "./workspace.ts";
import {Conflict} from "../audit.ts";

async function demand(member:string,kind:"address"|"query",payload:Query|{url:string}){
  const fingerprint=sha256(canonical([kind,payload]));
  const [row]=await sql`INSERT INTO source_requests(member_id,fingerprint,kind,payload)
    VALUES(${member},${fingerprint},${kind},${sql.json(payload)})
    ON CONFLICT(member_id,fingerprint) DO UPDATE SET fingerprint=excluded.fingerprint RETURNING id,state`;
  return row!;
}
export const addresses=z.object({urls:z.array(z.string().max(2048)).min(1).max(50)}).strict();
export async function requestSources(member:string,urls:string[]){
  const seen=new Set<string>(),rows=[];
  for(const raw of urls){
    const v=sourceInput.shape.url.safeParse(raw.trim());
    if(!v.success){rows.push({url:raw,state:"invalid"});continue;}
    const url=new URL(v.data).href;
    if(seen.has(url)){rows.push({url,state:"duplicate"});continue;}
    seen.add(url);
    const [source]=await sql`SELECT id,name FROM sources WHERE enabled AND participation_mode='editorial'
      AND coalesce(config->>'feedUrl',config->>'url')=ANY(${[v.data,url]}::text[]) ORDER BY id LIMIT 1`;
    rows.push(source?{url,state:"available",source}:{url,...await demand(member,"address",{url})});
  }
  return rows;
}

// A local lookup never calls a publisher. A match is not proof of complete coverage.
function nativeMatch(t:Tree,item:Entry):boolean{
  if("children" in t)return t.children.every(child=>nativeMatch(child,item));
  const v=t.value.toLowerCase();
  switch(t.field){
    case "ti":return item.title.toLowerCase().includes(v);
    case "au":return (item.authors as string[]??[]).some(a=>a.toLowerCase().includes(v));
    case "cat":return (item.categories as string[]??[]).some(a=>a.toLowerCase()===v);
    case "all":return [item.title,item.excerpt,item.authors,item.categories].join(" ").toLowerCase().includes(v);
    case "keyword":return [item.id,item.title,item.excerpt,item.topics].join(" ").toLowerCase().includes(v);
    case "id":return item.id.toLowerCase().replace(/^arxiv:/,"")===v;
    case "repo":return item.url.toLowerCase().startsWith("https://github.com/"+v+"/commit/");
    default:return true;
  }
}
export async function localQuery(m:TeamMember,q:Query,submit:boolean){
  const c=await explain(m.team_id,q);
  if(c.explain.unsupported.length)throw new Conflict("条件不受支持："+c.explain.unsupported.join("、"));
  const rows=await sql`SELECT r.payload FROM collection_records r JOIN collection_plans p ON p.id=r.plan_id
    WHERE p.spec->>'operation'=${q.operation} AND (p.scope='open-v1' OR p.scope=${"private:"+m.id})
    ORDER BY r.updated_at DESC,r.plan_id,r.native_id LIMIT 1001`;
  const window={lo:Date.parse(c.start),hi:Date.parse(c.end||date(Date.now())),page:1};
  const items=new Map<string,Entry>();
  for(const row of rows.slice(0,1000)){
    const item=row.payload as Entry;
    if(!items.has(item.id)&&nativeMatch(q.where,item)&&c.matches(item,window))items.set(item.id,item);
  }
  const [coverage]=await sql`SELECT min(r.window_start) AS start,max(r.window_end) AS through,
    bool_or(p.last_full IS NOT NULL AND p.checkpoint->>'complete'='true' AND p.spec=${sql.json(q)}::jsonb
      AND (p.checkpoint->>'through')::bigint>=${window.hi}) AS complete FROM collection_runs r
    JOIN collection_plans p ON p.id=r.plan_id WHERE p.spec->>'operation'=${q.operation}
    AND (p.scope='open-v1' OR p.scope=${"private:"+m.id}) AND r.state IN ('ok','empty')`;
  const covered=!!coverage?.complete&&rows.length<=1000;
  const request=submit?await demand(m.id,"query",q):undefined;
  return {covered,coverage,examined:Math.min(rows.length,1000),truncated:rows.length>1000,matched:items.size,
    samples:[...items.values()].slice(0,8).map(({title,url})=>({title,url})),request};
}

export const assistInput=z.object({kind:z.literal("queryFields"),query:z.string().trim().min(2).max(300),operation:z.enum(["Q02","Q04","D17"])}).strict();
const fieldLabels:Record<string,Record<string,string>>={
  Q02:{ti:"论文标题包含",au:"论文作者",cat:"学科代码",all:"论文关键词",id:"论文编号，单独查询"},
  Q04:{keyword:"项目关键词",org:"组织账号",language:"编程语言名称，如 Python",topic:"主题标签",stars:"至少多少颗星，纯数字",pushed:"最早推送日期 YYYY-MM-DD"},
  D17:{repo:"指定仓库，格式为组织/仓库"}
};
export function assistFields(operation:z.infer<typeof assistInput>["operation"],allowed:string[]){
  const labels={...fieldLabels[operation],title:"本地标题包含",omit:"本地标题排除",excerpt:"本地摘要包含"};
  return Object.fromEntries(Object.entries(labels).filter(([key])=>allowed.includes(key==="omit"?"title":key)));
}
// Some model providers represent an unspecified date as null or omit it.
const optionalDay=z.iso.date().or(z.literal("")).nullish().transform(d=>d??"");
export const assistedForm=z.object({
  fields:z.array(z.object({field:z.string(),value:z.string().trim().min(1).max(100)}).strict()).max(12),
  from:optionalDay,through:optionalDay,unresolved:z.array(z.string()).max(12)
}).strict();
export async function fillQuery(job:z.infer<typeof assistInput>&{team:string;member:string}){
  const allowed=(await capabilities(job.team))[job.operation]??[];
  const labels=assistFields(job.operation,allowed);
  const fields=Object.keys(labels);
  if(!fields.length)return {error:"当前工具没有可填写的字段"};
  if(!config.modelCallsEnabled)return {error:"模型未启用，请直接填写下方条件"};
  const schema=assistedForm;
  const result=await teamBilling.run(job.team,()=>chatJson({model:"default",purpose:"source_suggestions",
    subject:"fields:"+job.member,promptVersion:"fields-3:"+sha256(canonical([job.query,labels,job.operation,date(Date.now())])),
    schema,temperature:0,maxTokens:650,user:JSON.stringify({query:job.query,operation:job.operation,allowedFields:labels,today:date(Date.now())}),
    system:"把用户文字转为检索表单 JSON，不能访问网址。顶层格式必须为 {\"fields\":[],\"from\":\"\",\"through\":\"\",\"unresolved\":[]}。输出 fields 数组，每项为 {field:字段名,value:字符串值}。allowedFields 给出了当前工具允许的全部字段名与含义。只使用列出的字段名，每个最多一次，优先用专用字段。不要把缺失字段的条件改写成关键词。from 和 through 表示发表、创建或提交时间范围，格式 YYYY-MM-DD，未提及留空字符串。无法表示或不确定的要求放在 unresolved 字符串数组，不得放宽或猜测。全部明确返回 unresolved 空数组。"}));
  await completeReceipt(sql,result.receiptId);
  const output=result.data;
  if(output.unresolved.length||!output.fields.length||new Set(output.fields.map(f=>f.field)).size!==output.fields.length||
    output.fields.some(f=>!fields.includes(f.field)))
    return {error:"部分条件不受支持或不明确，请改写后重试："+output.unresolved.join("、")};
  return output;
}

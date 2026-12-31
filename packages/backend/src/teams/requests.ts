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
export async function fillQuery(job:z.infer<typeof assistInput>&{team:string;member:string}){
  const allowed=(await capabilities(job.team))[job.operation]??[];
  const fields=allowed.filter(f=>!["submittedDate","created","committed"].includes(f));
  if(fields.includes("title"))fields.push("omit");
  if(!config.modelCallsEnabled)return {error:"模型未启用，请直接填写下方条件"};
  const schema=z.object({fields:z.array(z.object({field:z.string(),value:z.string().trim().min(1).max(100)})).max(12),
    from:z.string(),through:z.string(),unresolved:z.array(z.string()).max(12)});
  const result=await teamBilling.run(job.team,()=>chatJson({model:"default",purpose:"source_suggestions",
    subject:"fields:"+job.member,promptVersion:"fields-1:"+sha256(canonical([job.query,fields,job.operation,date(Date.now())])),
    schema,temperature:0,maxTokens:650,user:JSON.stringify({query:job.query,operation:job.operation,fields,today:date(Date.now())}),
    system:"把用户文字转为检索表单 JSON，不能访问网址。fields 为 field 和 value 字符串对象数组。仅用传入字段，每个最多一次。ti 论文标题，au 作者，cat 学科代码，all 关键词，org 组织，stars 最少星数，pushed 最早更新日期，repo 组织/项目，title 本地标题包含，omit 标题排除。from 和 through 为 YYYY-MM-DD，未提及留空字符串。无法表示或不确定的要求放在 unresolved 字符串数组，不得放宽或猜测。"}));
  await completeReceipt(sql,result.receiptId);
  const output=result.data;
  if(output.unresolved.length||!output.fields.length||new Set(output.fields.map(f=>f.field)).size!==output.fields.length||
    output.fields.some(f=>!fields.includes(f.field))||[output.from,output.through].some(d=>d&&!z.iso.date().safeParse(d).success))
    return {error:"部分条件不受支持或不明确，请改写后重试："+output.unresolved.join("、")};
  return output;
}

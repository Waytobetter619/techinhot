import { readFile } from "node:fs/promises";
import { z } from "zod";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { tenantToken } from "../notify/feishu.ts";
import { mentionsTopic, type Evidence } from "./techin.ts";

const profile=z.object({name:z.string().min(1).max(100),platform:z.enum(["feishu","wecom"]),webhook:z.url(),
  topics:z.array(z.string().trim().min(2)).min(1)});
async function targets() {
  if (!process.env.RESEARCH_DELIVERY_TARGETS_FILE) return [];
  return z.array(profile).max(100).parse(JSON.parse(await readFile(process.env.RESEARCH_DELIVERY_TARGETS_FILE,"utf8")));
}

export async function sendResearchCards() {
  if (process.env.RESEARCH_DELIVERY_ENABLED!=="true") return;
  const rows=await sql`SELECT id,topic FROM research_reports WHERE team_id IS NULL AND created_at>now()-interval '1 day' ORDER BY created_at DESC LIMIT 200`;
  for (const t of await targets()) {
    const hook=new URL(t.webhook);
    const allowed=t.platform==="feishu" ? hook.hostname==="open.feishu.cn" && hook.pathname.startsWith("/open-apis/bot/v2/hook/")
      : hook.hostname==="qyapi.weixin.qq.com" && hook.pathname==="/cgi-bin/webhook/send";
    if (hook.protocol!=="https:" || hook.username || hook.password || hook.port || !allowed) throw new Error("消息目标须为已授权的官方机器人地址");
    for (const r of rows) {
      if (!t.topics.some(term=>mentionsTopic(r.topic,term))) continue;
      const key=t.platform+"/"+t.name;
      const claim=await sql`INSERT INTO research_deliveries(report_id,version,target,status) VALUES(${r.id},1,${key},'pending')
        ON CONFLICT DO NOTHING RETURNING report_id`;
      if (!claim.length) continue;
      const url=new URL("/admin/research",config.siteUrl);url.searchParams.set("id",r.id);
      const content=t.platform==="feishu" ? {msg_type:"interactive",card:{header:{title:{tag:"plain_text",content:r.topic}},
        elements:[{tag:"action",actions:[{tag:"button",text:{tag:"plain_text",content:"查看证据与报告"},url:url.href}]}]}}
        : {msgtype:"news",news:{articles:[{title:r.topic,description:"查看跨渠道证据与研究报告",url:url.href}]}};
      let status="unknown";
      try {
        const res=await fetch(hook,{method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},
          body:JSON.stringify(content),signal:AbortSignal.timeout(15000)});
        const data=z.object({code:z.number().optional(),StatusCode:z.number().optional(),errcode:z.number().optional()}).parse(await res.json());
        const code=t.platform==="feishu" ? data.code ?? data.StatusCode : data.errcode;
        if (res.ok && code===0) status="sent";
        else if (typeof code==="number" && code!==0) status="failed";
      } catch { /* A timed out delivery may already have reached the chat. */ }
      await sql`UPDATE research_deliveries SET status=${status},updated_at=now() WHERE report_id=${r.id} AND version=1 AND target=${key}`;
    }
  }
}

export async function exportFeishu(id:string,version:number) {
  if (process.env.RESEARCH_FEISHU_DOCS_ENABLED!=="true" || !process.env.RESEARCH_FEISHU_FOLDER_TOKEN)
    throw new Error("请启用飞书文档导出并配置授权目录");
  const [r]=await sql`SELECT p.topic,p.evidence,v.body FROM research_reports p JOIN research_revisions v ON v.report_id=p.id
    WHERE p.team_id IS NULL AND p.id=${id} AND v.version=${version}`;
  if (!r) return null;
  const token=await tenantToken();
  const claim=await sql`INSERT INTO research_deliveries(report_id,version,target,status) VALUES(${id},${version},'feishu-doc','pending') ON CONFLICT DO NOTHING RETURNING report_id`;
  if (!claim.length) {
    const [d]=await sql`SELECT status,external_url FROM research_deliveries WHERE report_id=${id} AND version=${version} AND target='feishu-doc'`;
    return d;
  }
  let link:string|null=null, status="unknown";
  async function api(path:string,payload:unknown) {
    const res=await fetch("https://open.feishu.cn/open-apis/docx/v1/"+path,{method:"POST",redirect:"error",
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
    const result=z.object({code:z.number(),data:z.unknown().optional()}).parse(await res.json());
    if (!res.ok || result.code!==0) throw new Error("飞书未确认");
    return result.data;
  }
  try {
    const doc=await api("documents",{title:r.topic+" · v"+version,folder_token:process.env.RESEARCH_FEISHU_FOLDER_TOKEN || undefined});
    const docId=z.string().regex(/^[a-zA-Z0-9_-]+$/).parse(z.object({document:z.object({document_id:z.string()})}).parse(doc).document.document_id);
    link="https://www.feishu.cn/docx/"+docId;
    const lines:string[]=[...String(r.body).split(/\r?\n/),"证据来源",...r.evidence.map((e:Evidence,i:number)=> "["+(i+1)+"] "+[e.at,e.title,e.reference,e.url].filter(Boolean).join(" · "))];
    const blocks=lines.flatMap(line=>(line.match(/[\s\S]{1,1800}/gu)??[" "]).map(content=>({block_type:2,text:{elements:[{text_run:{content}}]}})));
    for (let i=0;i<blocks.length;i+=40) await api("documents/"+docId+"/blocks/"+docId+"/children",{children:blocks.slice(i,i+40),index:-1});
    status="sent";
  } catch { /* Preserve a partial document URL for reconciliation; no blind re-send. */ }
  await sql`UPDATE research_deliveries SET status=${status},external_url=${link},updated_at=now() WHERE report_id=${id} AND version=${version} AND target='feishu-doc'`;
  return {status,external_url:link};
}

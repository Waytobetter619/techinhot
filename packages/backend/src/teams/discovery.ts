import { z } from "zod";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { publicKnowledge } from "../publication/knowledge.ts";
import { sql } from "../db.ts";
import { paidRequest, completeReceipt } from "../providers/receipts.ts";
import { relayPost } from "../providers/private-relay.ts";
import { consumeReview,yuanbaoBody } from "./search-review.ts";
import { suggest,discoverQuestion } from "./recommendations.ts";
import { teamBilling } from "./budget.ts";
import { preview, type Investigation } from "./monitors.ts";

const knowledge = z.object({ origin:z.union([z.url({protocol:/^https$/}),z.literal("relay")]), kb:z.string().regex(/^[\w-]+$/), key:z.string().min(1) });
export function binding(team:string) {
  try {
    const item = knowledge.safeParse(JSON.parse(process.env.WEKNORA_TEAM_BINDINGS || "{}")[team]);
    return item.success ? item.data : undefined;
  } catch { return undefined; }
}
export function connectors(team:string) {
  return {yuanbao:!!process.env.YUANBAO_SEARCH_KEY,weknora:!!binding(team)};
}

const page = z.object({title:z.string(),url:z.url({protocol:/^https?$/}),passage:z.string().nullish(),date:z.string().nullish()});
export function searchResults(provider:"yuanbao"|"weknora",payload:unknown) {
  if (provider==="yuanbao") {
    const result=z.object({Response:z.object({Pages:z.array(z.string())})}).parse(payload);
    return result.Response.Pages.slice(0,10).flatMap(raw=>{
      try {
        const p=page.parse(JSON.parse(raw)),url=new URL(p.url);
        if (url.username || url.password) return [];
        return [{title:p.title.slice(0,300),url:url.href,excerpt:p.passage?.slice(0,600) ?? "",date:p.date ?? ""}];
      } catch { return []; }
    });
  }
  const result=z.object({success:z.literal(true),data:z.array(z.object({
    content:z.string(),knowledge_title:z.string().nullish(),knowledge_id:z.string().nullish(),id:z.string().nullish(),chunk_index:z.number().nullish()
  }))}).parse(payload);
  return result.data.slice(0,10).map(p=>({title:p.knowledge_title || p.knowledge_id || "知识库片段",
    document:p.knowledge_id??"",chunk:p.id??String(p.chunk_index??""),url:null,excerpt:p.content.slice(0,600),date:""}));
}

// Recheck managed titles even on cached provider responses: a delayed
// remote deletion must not make withdrawn evidence searchable again.
export async function visibleMatches(team:string,kb:string,raw:unknown) {
  const hits=z.array(z.object({title:z.string(),url:z.string().nullable(),excerpt:z.string(),date:z.string(),document:z.string().optional(),chunk:z.string().optional(),marker:z.string().optional()})).parse(raw);
  const managed=/^THK[a-f0-9]{32} ([a-f0-9]{32}) /;
  if(!hits.some(hit=>managed.test(hit.marker??hit.title)))return hits;
  const live=await sql`SELECT p.digest,p.title,p.url FROM knowledge_exports e
    JOIN (${publicKnowledge()}) p ON p.article_id=e.article_id AND p.digest=e.digest
    WHERE e.team_id=${team} AND e.kb=${kb} AND e.state='ready'
      AND p.digest=ANY(${hits.map(hit=>managed.exec(hit.marker??hit.title)?.[1]??"")}::text[])`;
  return hits.filter(hit=>{
    const match=managed.exec(hit.marker??hit.title);
    return !match||live.some(r=>r.digest===match[1]);
  }).map(hit=>{
    const doc=live.find(r=>r.digest===managed.exec(hit.marker??hit.title)?.[1]);
    return doc?{...hit,marker:hit.marker??hit.title,title:doc.title as string,url:doc.url as string}:hit;
  });
}

export async function investigate(job:Investigation) {
  if (job.kind!=="suggest" && job.kind!=="question" && process.env.COLLECT_ENABLED!=="true") throw new Error("未启用采集");
  const member=await sql`SELECT 1 FROM team_members WHERE id=${job.member} AND team_id=${job.team}
    AND role='editor' AND revoked_at IS NULL`;
  if (!member.length) throw new Error("成员权限失效");
  try {
    if(job.kind==="research"){
      const {deepResearch}=await import("./deep-research.ts");
      return await deepResearch(job);
    }
    if(job.kind==="question")return await discoverQuestion(job.team,job.member,job.query,job.localOnly);
    if (job.kind==="suggest") {
      if(job.topicId&&!(await sql`SELECT 1 FROM discovery_topics d JOIN member_watches w ON w.id=d.watch_id
        WHERE w.member_id=${job.member} AND w.id=${job.topicId} AND w.name=${job.query} AND w.kind='topic'`).length)
        throw new Error("主动发现已取消");
      return await suggest(job.team,job.member,job.query);
    }
    if (job.kind==="preview") return await preview(job);
    const kb=binding(job.team), yuan=job.provider==="yuanbao";
    if (!connectors(job.team)[job.provider]) throw new Error("未绑定");
    if (job.provider==="yuanbao") await consumeReview(job);
    const relay = !yuan && kb?.origin==="relay";
    const url=relay ? "relay:"+kb!.kb : yuan ? "https://api.wsa.cloud.tencent.com/SearchPro" :
      new URL("/api/v1/knowledge-bases/"+kb!.kb+"/hybrid-search",kb!.origin).href;
    const body=yuan ? yuanbaoBody(job.query) : JSON.stringify({query_text:job.query,match_count:10});
    const auth:Record<string,string>=yuan ? {Authorization:"Bearer "+process.env.YUANBAO_SEARCH_KEY} : {"X-API-Key":kb!.key};
    await sql`INSERT INTO budgets(service,per_minute,per_hour,per_day,note)
      VALUES(${job.provider},10,100,500,'团队扩展检索') ON CONFLICT(service) DO NOTHING`;
    // Provider attempts have site limits and use the team's configured reservation ceiling.
    const r=await teamBilling.run(job.team,()=>paidRequest({service:job.provider,purpose:"member_lookup",
      identity:{url,body,member:job.member,window:Math.floor(Date.now()/900000)}},async()=>{
      if (relay) {
        const r = await relayPost({service:"knowledge",kb:kb!.kb},kb!.key,body,20000);
        if (!r.ok) throw new Error("Knowledge service HTTP "+r.status);
        return {response:searchResults(job.provider,await r.json())};
      }
      const response=requireOk(await guardedFetch(url,{method:"POST",body,timeoutMs:20000,maxBytes:2000000,
        redirectPolicy:"same-origin",headers:{...auth,"content-type":"application/json"}}));
      return {response:searchResults(job.provider,JSON.parse(response.text()))};
    }));
    await completeReceipt(sql,r.receiptId);
    return {results:!yuan?await visibleMatches(job.team,kb!.kb,r.response):r.response};
  } catch { throw new Error("未能取得结果，请检查访问条件、地址或团队额度"); }
}

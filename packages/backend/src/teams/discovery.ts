import { z } from "zod";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { indexItems,markerFor,phraseAt,shortPhrase,titleTargets } from "./knowledge-index.ts";
import { sql } from "../db.ts";
import { paidRequest, completeReceipt } from "../providers/receipts.ts";
import { relayPost } from "../providers/private-relay.ts";
import { consumeReview,yuanbaoBody } from "./search-review.ts";
import { suggest,discoverQuestion } from "./recommendations.ts";
import { teamBilling } from "./budget.ts";
import { preview, type Investigation } from "./monitors.ts";

const knowledge = z.object({ origin:z.union([z.url({protocol:/^https$/}),z.literal("relay")]), kb:z.string().regex(/^[\w-]+$/), key:z.string().min(1) });
export function binding(team:string,index=false) {
  try {
    const item = knowledge.safeParse(JSON.parse((index?process.env.WEKNORA_INDEX_BINDINGS:process.env.WEKNORA_TEAM_BINDINGS) || "{}")[team]);
    return item.success ? item.data : undefined;
  } catch { return undefined; }
}
export function connectors(team:string) {
  return {yuanbao:!!process.env.YUANBAO_SEARCH_KEY,weknora:!!binding(team)};
}

const page = z.object({title:z.string(),url:z.url({protocol:/^https?$/}),passage:z.string().nullish(),date:z.string().nullish()});
// WeKnora limits chunks before document deduplication. Give each shortlisted
// title room for several chunks, without widening the document or team scope.
export function knowledgeBody(query:string,ids:string[]) {
  return JSON.stringify({query_text:query,match_count:Math.min(30,Math.max(10,5*ids.length)),
    ...ids.length?{knowledge_ids:ids,vector_threshold:0,keyword_threshold:0}:{}});
}

export function searchResults(provider:"yuanbao"|"weknora",payload:unknown,indexQuery?:string) {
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
  // Hybrid search can return separate keyword/vector candidate lists. Rank
  // before truncating and do not let repeated chunks crowd out other documents.
  const rows=result.data.slice(0,indexQuery?60:10);
  if(indexQuery){
    const phrase=shortPhrase(indexQuery);
    const names=phrase?[phrase]:indexQuery.toLowerCase().match(/[a-z][a-z0-9.-]{1,}/g)??[indexQuery.toLowerCase()];
    const score=(p:typeof rows[number])=>{
      const title=(p.knowledge_title??"").replace(/^THK[a-f0-9]{32} [a-f0-9]{32} /,"");
      return names.reduce((v,t)=>v+(phraseAt(title,t)>=0?4:0)+(phraseAt(p.content,t)>=0?2:0),0);
    };
    const scores=new Map(rows.map(p=>[p,score(p)]));
    rows.sort((a,b)=>scores.get(b)!-scores.get(a)!);
    if(phrase)for(let i=rows.length-1;i>=0;i--)if(!scores.get(rows[i]!))rows.splice(i,1);
  }
  const seen=new Set<string>();
  return rows.filter(p=>{
    if(!indexQuery)return true;
    if(!p.knowledge_id||!p.id||seen.has(p.knowledge_id))return false;
    seen.add(p.knowledge_id);
    return true;
  }).slice(0,indexQuery?20:10).map(p=>({title:p.knowledge_title || p.knowledge_id || "知识库片段",
    document:p.knowledge_id??"",chunk:p.id??String(p.chunk_index??""),url:null,excerpt:p.content.slice(0,600),date:""}));
}

// Recheck managed titles even on cached provider responses: a delayed
// remote deletion must not make withdrawn evidence searchable again.
export async function visibleMatches(team:string,kb:string,raw:unknown,indexOnly=false) {
  const hits=z.array(z.object({title:z.string(),url:z.string().nullable(),excerpt:z.string(),date:z.string(),document:z.string().optional(),chunk:z.string().optional(),marker:z.string().optional()})).parse(raw);
  const managed=/^THK[a-f0-9]{32} ([a-f0-9]{32}) /;
  const keys=hits.map(h=>managed.exec(h.marker??h.title)?.[1]??"").filter(Boolean);
  const ids=hits.map(h=>h.document??"").filter(Boolean);
  const ledger=await sql`SELECT article_id,remote_id,digest,state FROM knowledge_exports
    WHERE team_id=${team} AND kb=${kb} AND (remote_id=ANY(${ids}::text[]) OR digest=ANY(${keys}::text[]))`;
  const live=ledger.length?await indexItems(ledger.map(r=>r.article_id)):new Map();
  return hits.flatMap(hit=>{
    const title=hit.marker??hit.title;
    const match=managed.exec(title);
    const row=ledger.find(r=>hit.document?r.remote_id===hit.document:
      match&&title.startsWith(markerFor(team,kb,r.article_id)+" "));
    if(!row)return indexOnly||match||title.startsWith("THK")?[]:[hit];
    const doc=live.get(row.article_id);
    if(!doc||row.state!=="ready"||row.digest!==doc.digest||
      !title.startsWith(markerFor(team,kb,row.article_id)+" "+doc.digest+" "))return [];
    return [{...hit,marker:title,title:doc.title,url:doc.url,recordKey:/^(arxiv:|github:)/.test(row.article_id)?
      row.article_id:"p:"+row.article_id}];
  });
}

export function investigate(job:Investigation) {
  return runInvestigation(job,false);
}

export function lookupIndex(team:string,member:string,query:string) {
  return runInvestigation({kind:"lookup",query:query.slice(0,120),team,member,provider:"weknora"},true);
}

async function runInvestigation(job:Investigation,indexOnly:boolean) {
  if (job.kind!=="queryFields" && job.kind!=="suggest" && job.kind!=="question" && process.env.COLLECT_ENABLED!=="true") throw new Error("未启用采集");
  const member=await sql`SELECT 1 FROM team_members WHERE id=${job.member} AND team_id=${job.team}
    AND role='editor' AND revoked_at IS NULL`;
  if (!member.length) throw new Error("成员权限失效");
  try {
    if(job.kind==="queryFields")return await (await import("./requests.ts")).fillQuery(job);
    if(job.kind==="collection")return await (await import("../sources/plans.ts")).previewQuery(job);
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
    const kb=binding(job.team,indexOnly), yuan=job.provider==="yuanbao";
    if (yuan?!connectors(job.team).yuanbao:!kb) throw new Error("未绑定");
    if (job.provider==="yuanbao") await consumeReview(job);
    const relay = !yuan && kb?.origin==="relay";
    const url=relay ? "relay:"+kb!.kb : yuan ? "https://api.wsa.cloud.tencent.com/SearchPro" :
      new URL("/api/v1/knowledge-bases/"+kb!.kb+"/hybrid-search",kb!.origin).href;
    const targets=indexOnly?await titleTargets(job.team,kb!.kb,job.query):[];
    const auth:Record<string,string>=yuan ? {Authorization:"Bearer "+process.env.YUANBAO_SEARCH_KEY} : {"X-API-Key":kb!.key};
    await sql`INSERT INTO budgets(service,per_minute,per_hour,per_day,note)
      VALUES(${job.provider},10,100,500,'团队扩展检索') ON CONFLICT(service) DO NOTHING`;
    // Provider attempts have site limits and use the team's configured reservation ceiling.
    const lookup=async(ids:string[])=>{
      const body=yuan?yuanbaoBody(job.query):knowledgeBody(job.query,ids);
      const r=await teamBilling.run(job.team,()=>paidRequest({service:job.provider,purpose:"member_lookup",
        identity:{url,body,...indexOnly?{policy:"public-index-3"}:{},member:job.member,window:Math.floor(Date.now()/900000)}},async()=>{
        if (relay) {
          const r = await relayPost({service:"knowledge",kb:kb!.kb},kb!.key,body,20000);
          if (!r.ok) throw new Error("Knowledge service HTTP "+r.status);
          return {response:searchResults(job.provider,await r.json(),indexOnly?job.query:undefined)};
        }
        const response=requireOk(await guardedFetch(url,{method:"POST",body,timeoutMs:20000,maxBytes:2000000,
          redirectPolicy:"same-origin",headers:{...auth,"content-type":"application/json"}}));
        return {response:searchResults(job.provider,JSON.parse(response.text()),indexOnly?job.query:undefined)};
      }));
      await completeReceipt(sql,r.receiptId);
      if(yuan)return z.array(z.unknown()).parse(r.response);
      const visible=await visibleMatches(job.team,kb!.kb,r.response,indexOnly);
      return ids.length?visible.filter(hit=>hit.document&&ids.includes(hit.document)):visible;
    };
    const results=await lookup(targets);
    return {results:targets.length&&!results.length?await lookup([]):results};
  } catch { throw new Error("未能取得结果，请检查访问条件、地址或团队额度"); }
}

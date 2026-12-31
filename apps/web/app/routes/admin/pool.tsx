import { useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/pool";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { AdminPage } from "../../features/admin/ui";
import { Button,Input,SourceFilter,filterSources,type Source } from "../../features/intelligence/ui";

type Demand={stage:string;revision:string;reason?:string;method?:string;expired:boolean;matched:number;total?:number;
  samples?:{title:string;url:string}[];failures:number;last_ok?:string;id:string;kind:"query"|"address";payload:{url?:string;operation?:string;from?:string;through?:string;where?:unknown}};
export async function loader({request}:Route.LoaderArgs) {
  const [demands,sources,report]=await Promise.all([adminGet<Demand[]>(request,"/api/admin/source-requests").catch(()=>null),adminGet<Source[]>(request,"/api/admin/pool"),adminGet<Report>(request,"/api/admin/collectors").catch(()=>null)]);
  return {sources,report,demands};
}
export default function Pool({loaderData:{sources,report,demands}}:Route.ComponentProps) {
  const {run,busy}=useAdminAction();
  const [query,search]=useState(""),[page,go]=useState(0);
  const filtered=sources.filter(s=>filterSources(s,query));
  const split=(value:FormDataEntryValue|null)=>String(value??"").split(/[,，、]/).map(s=>s.trim()).filter(Boolean);
  return <AdminPage title="信源池与标签" actions={<Link to="/admin/source-hub">信源中心</Link>}>
    <div className="ti-app th-work th-stack">
      {demands?<details className="ti-card ti-card--pad"><summary>采集需求与运行状态 · {demands.length}</summary>
        {demands.map(d=><div key={d.id} className="th-stack">
          <b style={{overflowWrap:"anywhere"}}>{d.kind==="address"?d.payload.url:[d.payload.operation,d.payload.from,"至",d.payload.through||"今天"].join(" ")}</b>
          <span>{d.stage==="active"?(d.failures?"连续失败 "+d.failures+" 次":d.last_ok?"最近采集成功 "+new Date(d.last_ok).toLocaleString():"已核验 · 等待首次采集"):
            d.stage==="review"?(d.expired?"试采已过期":"待核验"):d.stage==="failed"?d.reason:d.stage==="testing"?"试采中":"排队中"}</span>
          {d.samples?.length?<><span>{d.method} · 命中 {d.matched} 条{d.total!=null?" · 预计 "+d.total+" 条":""}</span>
            {d.samples.slice(0,5).map(s=><a className="ti-link" key={s.url} href={s.url} rel="noreferrer" target="_blank">{s.title} ↗</a>)}</>:null}
          {["review","failed"].includes(d.stage)&&<div className="th-row">{(["approve","retry","reject"] as const).map(action=>
            <Button key={action} disabled={busy||action==="approve"&&(d.stage!=="review"||d.expired||!d.matched)}
              onClick={()=>run("PATCH","/api/admin/source-requests/"+d.id,{revision:d.revision,action},{success:"已处理"})}>
              {action==="approve"?"核验通过并启用":action==="retry"?"重新试采":"驳回"}</Button>)}</div>}
        </div>)}</details>:<p>需求队列暂时不可用</p>}
      {report?<Library data={report}/>:<p>采集工具库暂不可用</p>}
      <div className="th-row"><div className="th-grow"><Input placeholder="搜索信源、产业或主题词" aria-label="筛选信源" value={query} onChange={e=>{search(e.target.value);go(0);}}/></div>
        <Link className="ti-btn ti-btn--primary" to="/admin/sources/new">添加公共信源</Link></div>
      <p>共 {filtered.length} 个来源。标签用逗号分隔，启用且参与编辑的来源可供成员订阅。标签调整会同步更新匹配结果。</p>
      <SourceFilter sources={filtered.slice(page*24,page*24+24)} onPick={s=>
        <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
          void run("PATCH","/api/admin/pool",{id:s.id,industries:split(f.get("industries")),topics:split(f.get("topics"))},{success:"标签已更新"});}}>
          <label>产业<Input name="industries" defaultValue={s.industries.join("，")}/></label>
          <label>主题词<Input name="topics" defaultValue={s.topics.join("，")}/></label>
          <div className="th-row"><Button variant="primary" type="submit" disabled={busy}>保存标签</Button>
            <Link className="ti-link" to={"/admin/sources/"+encodeURIComponent(s.id)}>{s.enabled && s.participation_mode==="editorial"?"管理采集":"未开放 · 管理"}</Link></div>
        </form>}/>
      <div className="th-row"><Button disabled={!page} onClick={()=>go(page-1)}>上一页</Button>{page+1}
        <Button disabled={(page+1)*24>=filtered.length} onClick={()=>go(page+1)}>下一页</Button></div>
    </div></AdminPage>;
}

type Tool={name:string;origin:string;input:string;filter:string;returns:string;history:string;increment:string};
type Report={
  operations:Record<string,Tool>;schemas:Record<string,{remote:Record<string,unknown>;returns:string[];version:number;verified:string}>;
  resources:{id:string;binding:string;name:string;status:string|null;primary_ok:string|null;fallback:string|null;last_ok:string|null;last_published:string|null;found_count:number;new_count:number;bodies:number;articles:number;interval_minutes:number}[];
  scripts:{id:string;name:string;status:string;fetched_count:number;pushed_count:number;total_cost_cny_7d:number;unpriced_calls_7d:number}[];
  personal:{operation:string;subscriptions:number;checks:number;changes:number;failed:number}[];
  receipts:{service:string;purpose:string;calls:number;failures:number;unpriced:number;currency:string;cost:number}[]
};
function Library({data:d}:{data:Report}){
  return <details className="ti-card ti-card--pad"><summary>采集工具库 · {Object.keys(d.operations).length} 项操作 / {d.resources.length} 个在用信源</summary>
    <details><summary>信源与采集健康</summary>
      {d.resources.map(s=><section className="th-entry" key={s.id}>
        <b>{s.name} · {s.binding} · 每 {s.interval_minutes} 分钟检查</b>
        <p>{s.primary_ok!==null?(s.primary_ok==="true"?"主站正常":"主站未取到内容")+" · 备用索引命中 "+s.fallback+" · ":""}
          {s.status==="ok"?(s.found_count===0?"成功 · 零命中":"成功"):s.status??"暂无运行"} · 读取 {s.found_count??"—"} / 新增 {s.new_count??"—"} · 近 7 天正文确认 {s.bodies}/{s.articles}</p>
        <p>最近成功 {s.last_ok??"—"} · 近 7 天最新发文 {s.last_published??"—"}</p>
      </section>)}
    </details>
    <details><summary>脚本同步、个人任务和调用成本</summary>
      {d.scripts.map(s=><p key={s.id}>{s.name} · {s.status??"无回执"} · 抓取 {s.fetched_count??"—"} / 推送 {s.pushed_count??"—"} · 7 天 {s.total_cost_cny_7d??"—"} 元 · 未定价 {s.unpriced_calls_7d}</p>)}
      {d.personal.map(s=><p key={s.operation}>{s.operation} · {s.subscriptions} 个关注 · 7 天检查 {s.checks} 次，失败 {s.failed} 次，变化 {s.changes} 条</p>)}
      {d.receipts.map((r,i)=><p key={i}>{r.service} / {r.purpose} · 7 天调用 {r.calls}，失败 {r.failures} · {r.cost??"—"} {r.currency} · 未定价 {r.unpriced}</p>)}
    </details>
    {Object.entries(d.operations).map(([k,t])=><details key={k}>
      <summary>{k} · {k[0]==="D"?"定向":"条件"} · {t.name}</summary>
      {d.schemas[k]&&<p>信源包 v{d.schemas[k].version} · {d.schemas[k].verified} · 原站字段 {Object.keys(d.schemas[k].remote).join("、")} · 返回 {d.schemas[k].returns.join("、")}</p>}
      <p>{t.origin} · {t.input}</p><p>本地处理 · {t.filter}</p><p>返回 · {t.returns}</p><p>历史 · {t.history}</p><p>增量 · {t.increment}</p>
    </details>)}
  </details>;
}

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/research";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { AdminPage, Button, Card, Input, Time } from "../../features/admin/ui";

interface Listing { id: string; topic: string; created_at: string; comparison?:boolean }
interface Report extends Listing {
  edition_snapshot?:string|null;
  coverage: { channel: string; status: string; count: number }[];
  evidence: { title: string; at: string; channel: string; reference: string; url?: string; relations?:{field:string;value:string}[] }[];
  revisions: { version: number; body: string; author: string; note: string; saved_at: string }[];
}

export async function loader({ request }: Route.LoaderArgs) {
  const query = new URL(request.url).searchParams;
  const id = query.get("id");
  const field=query.get("field"),value=query.get("value");
  const [reports, report, radar, editions, relations] = await Promise.all([
    adminGet<Listing[]>(request, "/api/admin/research"),
    id ? adminGet<Report>(request,"/api/admin/research/" + encodeURIComponent(id)) : null,
    adminGet<{hot:{topic:string;origin:string;sourceCount:number}[]; signals:{topic:string;repo:string;origin:string}[]}>(request,"/api/admin/research/radar"),
    adminGet<{kind:string;key:string;title:string;label:string}[]>(request,"/api/admin/research/editions"),
    field && value ? adminGet<{id:string;topic:string;title:string;reference:string;at:string}[]>(request,"/api/admin/research/relations?"+new URLSearchParams({field,value})) : [],
  ]);
  return { reports, report, radar, editions, relations, field, value, origin:query.get("origin") ?? "", topic: query.get("topic") ?? "", repo: query.get("repo") ?? "" };
}

function Revision({ report }: { report: Report }) {
  const [version, setVersion] = useState(report.revisions[0].version);
  const current = report.revisions.find(r => r.version === version)!;
  const [body, setBody] = useState(current.body);
  const [exportState,setExportState]=useState<{status:string;external_url:string|null}|null>(null);
  const [note, setNote] = useState("");
  const { run, busy } = useAdminAction();
  const bibliography = report.evidence.map((e,i) => "[" + (i+1) + "] " + [e.at.slice(0,10),e.channel,e.title,e.reference,e.url].filter(Boolean).join(" · ")).join("\n");
  function download() {
    const url = URL.createObjectURL(new Blob([body + "\n\n## 证据来源\n" + bibliography], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = report.topic + "-v" + version + ".md"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <Card title={report.topic}>
    <style>{`@media print { body * {visibility:hidden} .research-print,.research-print * {visibility:visible} .research-print {display:block!important;position:absolute;inset:0 auto auto 0;width:100%;white-space:pre-wrap;color:black;background:white} }`}</style>
    <article className="research-print hidden">{body+"\n\n证据来源 · v"+version+"\n"+bibliography}</article>
    <div className="flex flex-wrap gap-3">{report.coverage.map(c => <span key={c.channel}>{c.channel} · {c.status === "unavailable" ? "未取得数据" : c.count + " 条" + (c.status === "limited" ? "（限量）" : "")}</span>)}</div>
    <label>历史版本 <select value={version} onChange={e => {const v = report.revisions.find(r => r.version === Number(e.target.value))!; setVersion(v.version); setBody(v.body); setNote(""); setExportState(null);}}>
      {report.revisions.map(r => <option key={r.version} value={r.version}>v{r.version} · {r.author}</option>)}</select></label>
    {current.note && <p>{current.note}</p>}
    <textarea className="mt-3 w-full border p-3" rows={14} aria-label="报告正文" value={body} onChange={e => setBody(e.target.value)} readOnly={version !== report.revisions[0].version}/>
    <div className="flex flex-wrap gap-2"><Input value={note} onChange={e=>setNote(e.target.value)} placeholder="本次修订说明" aria-label="修订说明"/>
      <Button disabled={busy || version !== report.revisions[0].version || !body.trim()} onClick={() => void run("POST", "/api/admin/research/" + report.id + "/revisions", { version, body, note })}>保存新版本</Button>
      <a href={"/api/admin/research/"+report.id+"/word/"+version}>下载已存版本 Word</a><Button disabled={busy} onClick={async()=>{setExportState(await run<{status:string;external_url:string|null}>("POST","/api/admin/research/"+report.id+"/feishu/"+version,{}, {revalidate:false}));}}>生成飞书文档</Button>
      {exportState && <span>{exportState.status==="sent"?"已导出":"待核对投递状态"} {exportState.external_url && <a href={exportState.external_url}>打开文档</a>}</span>}
      <Button onClick={download}>导出 Markdown</Button><Button onClick={()=>window.print()}>打印 / PDF</Button></div>
    <ol className="mt-4 list-decimal pl-5">{report.evidence.map((e,i) => <li key={i}>{e.url ? <a href={e.url} rel="noreferrer" target="_blank">{e.title}</a> : e.title} · {e.channel} · {e.reference}
      {e.relations?.map(edge=><div key={edge.field+edge.value}>{edge.field} · <Link to={"?"+new URLSearchParams({id:report.id,field:edge.field,value:edge.value})}>{edge.value}</Link></div>)}</li>)}</ol>
  </Card>;
}

export default function Research({ loaderData }: Route.ComponentProps) {
  const { reports, report } = loaderData;
  const [topic,setTopic] = useState(loaderData.topic), [repo,setRepo] = useState(loaderData.repo);
  const [comparison,setComparison]=useState("");
  const [job,setJob] = useState(""), [status,setStatus] = useState("");
  const { run, busy } = useAdminAction();
  const navigate = useNavigate();
  useEffect(()=>{setTopic(loaderData.topic);setRepo(loaderData.repo);},[loaderData.topic,loaderData.repo]);
  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch("/api/sources/jobs/" + job, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (data.state === "completed" && data.result?.id) {setJob(""); setStatus(""); void navigate("?id=" + encodeURIComponent(data.result.id));}
        else if (["active","retry","created"].includes(data.state)) timer = setTimeout(poll, 1500);
        else {setJob("");setStatus("生成失败，请查看 worker 任务记录。");}
      } catch {if (!controller.signal.aborted) {setJob("");setStatus("暂时无法读取任务，可稍后刷新报告列表。");}}
    }
    void poll();
    return () => {controller.abort();clearTimeout(timer);};
  },[job,navigate]);
  return <AdminPage title="脉络研判与报告"><Card title="近 30 天侦察">
    <form className="flex flex-wrap gap-2" onSubmit={async e => {e.preventDefault();const result = await run<{jobId:string}>("POST","/api/admin/research",{topic,repo:repo.trim() || undefined,origin:topic===loaderData.topic && repo===loaderData.repo ? loaderData.origin || undefined : undefined},{revalidate:false});
      if (result) {setJob(result.jobId);setStatus("正在查询外部渠道和历史材料…");}}}>
      <Input aria-label="公开检索主题" placeholder="公开检索的企业或技术主题" required minLength={2} maxLength={120} value={topic} onChange={e=>setTopic(e.target.value)}/>
      <Input aria-label="GitHub 仓库" placeholder="GitHub 仓库（可选，owner/repo）" value={repo} onChange={e=>setRepo(e.target.value)}/>
      <Button type="submit" disabled={busy || !!job}>检索并生成报告</Button></form><p role="status">{status}</p>
  </Card>{report && <Revision key={report.id + ":" + report.revisions[0].version} report={report}/>}
    {report && !report.edition_snapshot?.startsWith("compare/") && <Card title="专题对比"><form onSubmit={async e=>{e.preventDefault();
      const result=await run<{id:string}>("POST","/api/admin/research/compare",{left:report.id,right:comparison},{revalidate:false});
      if (result) {setComparison("");void navigate("?id="+result.id);}
    }}><label>与当前专题对比 <select required value={comparison} onChange={e=>setComparison(e.target.value)}><option value="">选择已保存专题</option>
      {reports.filter(r=>r.id!==report.id && !r.comparison).map(r=><option value={r.id} key={r.id}>{r.topic}</option>)}</select></label>
      <Button type="submit" disabled={busy || !comparison || comparison===report.id}>保存对比报告</Button></form></Card>}
    {loaderData.field && loaderData.value && <Card title={loaderData.field+" · "+loaderData.value}>{loaderData.relations.length
      ? loaderData.relations.map((r,i)=><p key={r.id+i}><Link to={"?id="+r.id}>{r.topic}</Link> · {r.at} · {r.title} · {r.reference}</p>)
      : <p>暂无关联记录</p>}</Card>}
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="跨渠道弱信号">{loaderData.radar.signals.length ? loaderData.radar.signals.map(s=><p key={s.repo+s.origin}><Link to={"?"+new URLSearchParams(s)}>{s.topic} · {s.repo}</Link></p>) : <p>暂无预警</p>}</Card>
      <Card title="高热产业事件">{loaderData.radar.hot.length ? loaderData.radar.hot.map(s=><p key={s.origin}><Link to={"?"+new URLSearchParams({topic:s.topic,origin:s.origin})}>{s.topic}</Link> · {s.sourceCount} 个来源</p>) : <p>暂无热点排名</p>}</Card>
    </div>
    <Card title="日报、周报与月报">{loaderData.editions.length ? loaderData.editions.map(e=><p key={e.kind+e.key}>
      <a href={"/"+e.kind+"/"+e.key}>{e.label} · {e.key} · {e.title}</a>{" "}
      <Button disabled={busy} onClick={async()=>{const saved=await run<{id:string}>("POST","/api/admin/research/editions",{kind:e.kind,key:e.key},{revalidate:false});
        if (saved) void navigate("?id="+saved.id);}}>编辑研究副本</Button></p>) : <p>暂无已出版的刊物</p>}</Card>
    <Card title="已保存报告">{reports.length ? reports.map(r=><p key={r.id}><Link to={"?id="+r.id}>{r.topic}</Link> · <Time at={r.created_at}/></p>) : <p>暂无报告</p>}</Card></AdminPage>;
}

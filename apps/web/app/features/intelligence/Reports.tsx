import {useCallback,useEffect,useState,type FormEvent} from "react";
import {useSearchParams} from "react-router";
import {Button,Card,Input,request} from "./ui";
import type {Account} from "../../routes/team";
type Listing={id:string;topic:string};
type Feed={id:string;name:string;url:string};
type Report=Listing & {revisions:{version:number;body:string;note:string;author:string}[]};
type Edition={kind:string;key:string;label:string;title:string};

export function Reports({token,initial}:{token:string;initial:Account}) {
  const [account,setAccount]=useState(initial),[sources,setSources]=useState<Feed[]>([]),[reports,setReports]=useState<Listing[]>([]);
  const [editions,setEditions]=useState<Edition[]>([]),[report,setReport]=useState<Report|null>(null);
  const [job,setJob]=useState(""),[status,setStatus]=useState(""),[busy,setBusy]=useState(false);
  const [params]=useSearchParams();
  const edition=params.get("edition");
  const id=params.get("id");
  useEffect(()=>{
    if(!id||!/^[a-f0-9-]{36}$/i.test(id))return;
    let live=true;
    request<Report>(token,"/reports/"+id).then(r=>{if(live)setReport(r);}).catch(()=>{if(live)setStatus("报告不可用");});
    return ()=>{live=false;};
  },[token,id]);
  const selected=editions.findIndex(v=>v.kind+"/"+v.key===edition);
  const editor=account.role==="editor";
  const refresh=useCallback(async()=>{
    const [a,s,r,e]=await Promise.allSettled([request<Account>(token,""),request<Feed[]>(token,"/sources"),
      request<Listing[]>(token,"/reports"),request<Edition[]>(token,"/editions")]);
    if(a.status==="fulfilled")setAccount(a.value);
    if(s.status==="fulfilled")setSources(s.value);
    if(r.status==="fulfilled")setReports(r.value);
    if(e.status==="fulfilled")setEditions(e.value);
    const missing=["账号","共享信源","报告","刊物"].filter((_,i)=>[a,s,r,e][i]?.status==="rejected");
    if(missing.length)setStatus(missing.join("、")+"读取失败，请刷新。");
  },[token]);
  useEffect(()=>{void refresh().catch(e=>setStatus(e.message));},[refresh]);
  useEffect(()=>{
    if (!job) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try {
        const r=await request<{state:string;id:string;reason?:string}>(token,"/jobs/"+job);
        if (!active) return;
        if (["created","active","retry"].includes(r.state)) {timer=setTimeout(poll,2000);return;}
        setJob("");setStatus(r.state==="completed"?"报告已生成":r.reason || "任务已结束");
        if (r.state==="completed") setReport(await request<Report>(token,"/reports/"+r.id));
        await refresh();
      } catch(e) {if(active){setStatus((e as Error).message);setJob("");}}
    }
    void poll();
    return ()=>{active=false;clearTimeout(timer);};
  },[job,token,refresh]);
  async function action(fn:()=>Promise<void>){
    setBusy(true);setStatus("");
    try {await fn();await refresh();} catch(e){setStatus((e as Error).message);} finally {setBusy(false);}
  }
  const fields=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();return new FormData(e.currentTarget);};
  const b=account.budget;
  return <div className="th-stack"><h1>研究报告</h1>
    <div className="grid gap-4"><p>{account.name} · {editor?"编辑成员":"只读成员"}</p>
    <Card title={b.month+" · 团队 Token 预算"}><p>额度 {b.monthly_tokens}　已结算 {b.spent}　预留 {b.held}　可用 {b.remaining}</p></Card>
    <Card title="团队共享信源">{sources.map(s=><div key={s.id}>{s.name} · {s.url} {editor && <Button disabled={busy} onClick={()=>void action(async()=>{await request(token,"/sources/"+s.id,"DELETE");})}>移除</Button>}</div>)}
      <p className="ti-muted">这里的来源可供团队研究使用。个人网址须经试采并明确分享，其他成员才能在报告里使用。</p></Card>
    {editor && <Card title="新建团队研究报告"><form onSubmit={e=>{const f=fields(e);void action(async()=>{
      const r=await request<{jobId:string}>(token,"/research","POST",{topic:f.get("topic"),sourceIds:f.getAll("source")});setJob(r.jobId);setStatus("研究任务已提交");});}}>
      <Input name="topic" required minLength={2} maxLength={120} placeholder="向公开渠道检索的主题" aria-label="研究主题"/>
      {sources.map(s=><label className="ml-3" key={s.id}><input type="checkbox" name="source" value={s.id}/> {s.name}</label>)}
      <Button type="submit" disabled={busy || !!job}>生成报告</Button></form></Card>}
    <Card title="团队报告">{reports.length===0 && <p>暂无报告</p>}{reports.map(r=><div key={r.id}><Button disabled={busy} onClick={()=>void action(async()=>setReport(await request<Report>(token,"/reports/"+r.id)))}>{r.topic}</Button></div>)}
    {editor && editions.length>0 && <form onSubmit={e=>{const f=fields(e);const item=f.has("edition") && editions[Number(f.get("edition"))];if(item)void action(async()=>{
      const r=await request<Listing>(token,"/editions","POST",{kind:item.kind,key:item.key});setReport(await request<Report>(token,"/reports/"+r.id));});}}>
      {edition&&selected<0&&<p role="status">本期不在可复制列表中，请另选刊物。</p>}<details key={edition} open><summary>选择公共刊物</summary>{editions.map((v,i)=><label className="th-option" key={v.kind+v.key}><input type="radio" name="edition" value={i} defaultChecked={i===(edition?selected:0)}/>{v.label} · {v.key}</label>)}</details> <Button type="submit" disabled={busy}>建立团队副本</Button></form>}</Card>
    {report && <Card title={report.topic}><form key={report.id+"/"+report.revisions[0].version} onSubmit={e=>{const f=fields(e);void action(async()=>{
      await request(token,"/reports/"+report.id+"/revisions","POST",{version:report.revisions[0].version,body:f.get("body"),note:f.get("note")});
      setReport(await request<Report>(token,"/reports/"+report.id));});}}>
      <textarea name="body" aria-label="报告正文" className="w-full border p-2" rows={12} readOnly={!editor} defaultValue={report.revisions[0].body}/>
      {editor && <><Input name="note" aria-label="修订说明" placeholder="修订说明"/><Button type="submit" disabled={busy}>保存新版本</Button></>}
      </form>{report.revisions.map(r=><details key={r.version}><summary>v{r.version} · {r.author} {r.note}</summary><pre className="whitespace-pre-wrap">{r.body}</pre></details>)}</Card>}
    <p role="status">{status}</p></div></div>;
}

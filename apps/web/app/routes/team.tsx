import {useCallback,useEffect,useState,type FormEvent} from "react";
import {AdminPage,Button,Card,Input} from "../features/admin/ui";

type Budget={month:string;monthly_tokens:number;remaining:number;held:number;spent:number};
type Account={team:string;name:string;role:"reader"|"editor";budget:Budget};
type Listing={id:string;topic:string};
type Feed={id:string;name:string;url:string};
type Report=Listing & {revisions:{version:number;body:string;note:string;author:string}[]};
type Edition={kind:string;key:string;label:string;title:string};

async function request<T>(token:string,path:string,method="GET",body?:unknown):Promise<T> {
  const res=await fetch("/api/team"+path,{method,cache:"no-store",credentials:"omit",
    headers:{authorization:"Bearer "+token,...(body===undefined?{}:{"content-type":"application/json"})},
    body:body===undefined?undefined:JSON.stringify(body)});
  const result=await res.json();
  if (!res.ok) throw new Error(result.detail || "团队请求失败");
  return result;
}

function Workspace({token,initial,logout}:{token:string;initial:Account;logout:()=>void}) {
  const [account,setAccount]=useState(initial),[sources,setSources]=useState<Feed[]>([]),[reports,setReports]=useState<Listing[]>([]);
  const [editions,setEditions]=useState<Edition[]>([]),[report,setReport]=useState<Report|null>(null);
  const [job,setJob]=useState(""),[status,setStatus]=useState(""),[busy,setBusy]=useState(false);
  const editor=account.role==="editor";
  const refresh=useCallback(async()=>{
    const [a,s,r,e]=await Promise.all([request<Account>(token,""),request<Feed[]>(token,"/sources"),
      request<Listing[]>(token,"/reports"),request<Edition[]>(token,"/editions")]);
    setAccount(a);setSources(s);setReports(r);setEditions(e);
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
  return <AdminPage title={account.team} actions={<Button onClick={logout}>退出团队</Button>}>
    <div className="grid gap-4"><p>{account.name} · {editor?"编辑成员":"只读成员"}</p>
    <Card title={b.month+" · 团队 Token 预算"}><p>额度 {b.monthly_tokens}　已结算 {b.spent}　预留 {b.held}　可用 {b.remaining}</p></Card>
    <Card title="自定义信源">{sources.map(s=><div key={s.id}>{s.name} · {s.url} {editor && <Button disabled={busy} onClick={()=>void action(async()=>{await request(token,"/sources/"+s.id,"DELETE");})}>移除</Button>}</div>)}
      {editor && <form className="flex flex-wrap gap-2" onSubmit={e=>{const f=fields(e);void action(async()=>{await request(token,"/sources","POST",{name:f.get("name"),url:f.get("url")});});}}>
        <Input required name="name" aria-label="信源名称" placeholder="信源名称"/><Input required name="url" type="url" aria-label="订阅地址" placeholder="HTTPS RSS / Atom 地址"/><Button type="submit" disabled={busy}>保存订阅</Button></form>}</Card>
    {editor && <Card title="新建团队研究报告"><form onSubmit={e=>{const f=fields(e);void action(async()=>{
      const r=await request<{jobId:string}>(token,"/research","POST",{topic:f.get("topic"),sourceIds:f.getAll("source")});setJob(r.jobId);setStatus("研究任务已提交");});}}>
      <Input name="topic" required minLength={2} maxLength={120} placeholder="向公开渠道检索的主题" aria-label="研究主题"/>
      {sources.map(s=><label className="ml-3" key={s.id}><input type="checkbox" name="source" value={s.id}/> {s.name}</label>)}
      <Button type="submit" disabled={busy || !!job}>生成报告</Button></form></Card>}
    <Card title="团队报告">{reports.length===0 && <p>暂无报告</p>}{reports.map(r=><div key={r.id}><Button disabled={busy} onClick={()=>void action(async()=>setReport(await request<Report>(token,"/reports/"+r.id)))}>{r.topic}</Button></div>)}
    {editor && editions.length>0 && <form onSubmit={e=>{const f=fields(e);const item=editions[Number(f.get("edition"))];if(item)void action(async()=>{
      const r=await request<Listing>(token,"/editions","POST",{kind:item.kind,key:item.key});setReport(await request<Report>(token,"/reports/"+r.id));});}}>
      <label>公共刊物 <select name="edition">{editions.map((v,i)=><option key={v.kind+v.key} value={i}>{v.label} · {v.key}</option>)}</select></label> <Button type="submit" disabled={busy}>建立团队副本</Button></form>}</Card>
    {report && <Card title={report.topic}><form key={report.id+"/"+report.revisions[0].version} onSubmit={e=>{const f=fields(e);void action(async()=>{
      await request(token,"/reports/"+report.id+"/revisions","POST",{version:report.revisions[0].version,body:f.get("body"),note:f.get("note")});
      setReport(await request<Report>(token,"/reports/"+report.id));});}}>
      <textarea name="body" aria-label="报告正文" className="w-full border p-2" rows={12} readOnly={!editor} defaultValue={report.revisions[0].body}/>
      {editor && <><Input name="note" aria-label="修订说明" placeholder="修订说明"/><Button type="submit" disabled={busy}>保存新版本</Button></>}
      </form>{report.revisions.map(r=><details key={r.version}><summary>v{r.version} · {r.author} {r.note}</summary><pre className="whitespace-pre-wrap">{r.body}</pre></details>)}</Card>}
    <p role="status">{status}</p></div></AdminPage>;
}

export default function TeamPage() {
  const [session,setSession]=useState<{token:string;account:Account}|null>(null),[error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  if(session) return <Workspace token={session.token} initial={session.account} logout={()=>{setSession(null);setError("");}}/>;
  return <AdminPage title="团队工作区"><Card title="成员登录"><form onSubmit={async e=>{
    e.preventDefault();const token=String(new FormData(e.currentTarget).get("token") ?? "").trim();
    setBusy(true);try {setSession({token,account:await request<Account>(token,"")});}catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }}><Input type="password" autoComplete="off" name="token" required aria-label="成员凭据" placeholder="成员凭据"/> <Button type="submit" disabled={busy}>进入工作区</Button></form><p role="status">{error}</p></Card></AdminPage>;
}

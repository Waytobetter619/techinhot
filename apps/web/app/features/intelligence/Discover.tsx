import {useEffect,useState} from "react";
import {Button,Card,Icon,Input,SourceFilter,filterSources,request,type Source} from "./ui";

type Provider="yuanbao"|"weknora";
type Sample={title:string;url:string|null;excerpt?:string;date?:string};
type Terms={include:string[];exclude:string[];assisted:boolean};
type Trial={name:string;filter?:Terms;recommendation?:string;reason?:string;clarification?:string;
  attempts?:{label:string;count:number;matched:number}[];sourceId?:string;count:number;matched:number;samples:Sample[];
  plan?:Terms & {mode:"feed"|"list"|"page"|"json"}};
export type Catalogue={sources:Source[];providers:Record<Provider,boolean>};
type Props={token:string;catalogue:Catalogue;following:Set<string>;editor:boolean;onDone:()=>void};
export function Discover({token,catalogue,following,editor,onDone}:Props) {
  const [query,setQuery]=useState(""),[limit,setLimit]=useState(18);
  const [address,setAddress]=useState(""),[intent,setIntent]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [trial,setTrial]=useState<(Trial & {id:string})|null>(null);
  const [results,setResults]=useState<Sample[]|null>(null);
  const [job,setJob]=useState("");
  const [adding,showForm]=useState(false);
  const tags=new Map<string,number>();
  for (const s of catalogue.sources) for(const tag of new Set([...s.industries,...s.topics])) tags.set(tag,(tags.get(tag)??0)+1);
  const visible=catalogue.sources.filter(s=>filterSources(s,query));
  function search(q:string){setQuery(q);setLimit(18);setResults(null);setError("");}
  function open(url=""){setAddress(url);setIntent("");setTrial(null);showForm(true);setError("");}
  async function send(path:string,data?:unknown) {
    setBusy(true);setError("");setTrial(null);
    try {
      const result=await request<{id:string}>(token,path,"POST",data);
      if(path==="/investigations") setJob(result.id);
      else onDone();
    } catch(e){setError((e as Error).message);setBusy(false);}
  }
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,attempts=0;
    async function poll(){
      try {
        const r=await request<{state:string;result:Trial|{results:Sample[]}}>(token,"/investigations/"+job);
        if(!active)return;
        if(["created","active","retry"].includes(r.state) && ++attempts<150){timer=setTimeout(poll,1800);return;}
        if(r.state!=="completed" || !r.result)throw new Error("暂时没有取得样本。请检查公开地址是否可读，或联系管理员检查采集服务和额度。");
        if("results" in r.result)setResults(r.result.results);
        else setTrial({...r.result,id:job});
      }catch(e){if(active)setError((e as Error).message);}
      if(active){setJob("");setBusy(false);}
    }
    void poll();return ()=>{active=false;clearTimeout(timer);};
  },[token,job]);
  const conditions=trial?.filter??trial?.plan;
  return <div className="th-stack">
    <div className="th-row"><h1 className="th-grow">{adding?"添加个人信源":"发现信源"}</h1>
      {editor && <Button disabled={busy} icon={adding?"arrow-right":"plus"} variant={adding?"secondary":"primary"} onClick={()=>adding?showForm(false):open()}>{adding?"返回信源池":"添加网址"}</Button>}</div>
    {(busy||error) && <p role="status" className="th-hint">{error || (adding?"正在检查信源池、比较可用样本并核对关注条件…":"正在处理，请稍候…")}</p>}
    {adding ? <>
      <Card title="你想关注哪个网站？">
        <p className="ti-muted">只需提供公开网址。系统会先查找已有信源，再根据样本选择读取方式。确认后才开始监测。</p>
        <form onSubmit={e=>{e.preventDefault();void send("/investigations",{kind:"preview",url:address.trim(),intent});}}>
          <label>信源地址<Input required type="url" pattern="https://.+" placeholder="https://…" value={address} disabled={busy} onChange={e=>{setAddress(e.target.value);setTrial(null);}}/></label>
          <label>你想收到什么？（选填）<Input maxLength={300} placeholder="例如，只看固态电池、量产，排除招聘" value={intent} disabled={busy} onChange={e=>{setIntent(e.target.value);setTrial(null);}}/></label>
          <p className="ti-muted">只提交公开 HTTPS 地址，请勿包含密钥。开启智能识别时，模型将处理需求与页面片段。确认前不会持续采集。</p>
          <Button type="submit" disabled={busy} variant="accent" icon="sparkle">试采并预览</Button>
        </form>
      </Card>
      {trial && <Card title={trial.name}>
        <div className="th-row"><span className="ti-tag ti-tag--brand">{conditions?.assisted?"AI 识别":"自动检测"}</span>
          <b>{trial.recommendation||(trial.sourceId?"公共信源池":"试采结果")}</b>
          <span>{trial.sourceId?"随公共池更新":trial.matched?"每 30 分钟检查":""}</span></div>
        {trial.reason&&<p>{trial.reason}</p>}
        {conditions&&<p>包含任一 · {conditions.include.join(" / ")||"全部"}　排除 · {conditions.exclude.join(" / ")||"无"}</p>}
        {!!trial.attempts?.length&&trial.attempts.length>1&&<details className="th-hint">
          <summary>查看各方式的试采结果</summary>
          {trial.attempts.map((a,i)=><p key={i}>{a.label} · {a.count?"检查 "+a.count+" 条，符合 "+a.matched+" 条":"未取得有效样本"}</p>)}
        </details>}
        <strong>本次检查 {trial.count} 条，符合 {trial.matched} 条</strong>
        {trial.samples.map(s=><div className="th-entry" key={s.url}><a className="ti-link" href={s.url!} target="_blank" rel="noreferrer">{s.title} <Icon name="arrow-up-right"/></a><p>{s.excerpt?.slice(0,180)}</p></div>)}
        {trial.matched ? <Button variant="primary" icon="check" disabled={busy} onClick={()=>void send("/investigations/"+trial.id+"/confirm")}>确认并持续关注</Button>:<div className="th-hint th-stack" role="status">
          <p>{trial.clarification||"没有符合的内容。请修改上方需求，再次试采。"}</p>
          {!!intent&&trial.count>0&&<Button disabled={busy} onClick={()=>{setIntent("");void send("/investigations",{kind:"preview",url:address.trim(),intent:""});}}>先看未筛选样本</Button>}
        </div>}
      </Card>}
    </> : <>
      <section className="ti-card ti-card--pad th-stack">
        <div className="th-row"><div className="th-grow"><Input aria-label="搜索信源" maxLength={120} value={query} disabled={busy} onChange={e=>search(e.target.value)} placeholder="搜索产业、主题词或信源名称"/></div>
          {editor && <Button variant="primary" icon="bell" disabled={!query.trim()||busy} onClick={()=>void send("/watches",{kind:"topic",value:query.trim()})}>关注此主题</Button>}</div>
        <div className="th-row">{[...tags].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([tag,n])=>
          <button className="ti-chip" aria-pressed={query===tag} key={tag} disabled={busy} onClick={()=>search(query===tag?"":tag)}>{tag} <span className="ti-count">{n}</span></button>)}</div>
        <p className="ti-muted">关注主题后，将自动匹配公共池中的标题、摘要和标签，包括以后加入的来源。</p>
        {editor && <div className="th-row">扩展查询
          {(["yuanbao","weknora"] as const).map(provider=><Button key={provider} disabled={busy||!catalogue.providers[provider]||!query.trim()} icon="search"
            onClick={()=>void send("/investigations",{kind:"lookup",provider,query:query.trim()})}>{provider==="yuanbao"?"元宝搜索":"WeKnora"}{!catalogue.providers[provider]?" · 未连接":""}</Button>)}
          <small className="ti-muted">仅点击时向所选服务发送搜索词</small></div>}
      </section>
      {results && <Card title={"扩展结果 · "+results.length}>{results.map((s,i)=><div className="th-entry" key={i}>
        {s.url?<a className="ti-link" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>:<h3>{s.title}</h3>}<p>{s.excerpt}</p><small>{s.date}</small>
        {s.url?.startsWith("https://") && <Button variant="ghost" disabled={busy} onClick={()=>open(s.url!)}>试采此网址</Button>}</div>)}</Card>}
      <h2>公共信源池 <span className="ti-num">{visible.length}</span></h2>
      {!visible.length && <p className="ti-muted">没有找到信源。可清空筛选条件，或直接关注主题。</p>}
      <SourceFilter sources={visible.slice(0,limit)} onPick={s=>editor && <Button disabled={busy||following.has(s.id)} icon={following.has(s.id)?"check":"plus"} onClick={()=>void send("/watches",{kind:"source",value:s.id})}>{following.has(s.id)?"已关注":"关注信源"}</Button>}/>
      {visible.length>limit && <Button onClick={()=>setLimit(limit+18)}>查看更多</Button>}
    </>}
  </div>;
}

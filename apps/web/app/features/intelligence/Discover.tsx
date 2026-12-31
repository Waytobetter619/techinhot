import {Reviews} from "./SourceOps";
import {Batch} from "./Batch";
import {SubmitSources} from "./PackTools";
import {useEffect,useState} from "react";
import {Button,Card,Icon,Input,SourceFilter,filterSources,request,stamp,type Source} from "./ui";

type Provider="yuanbao"|"weknora";
type Sample={title:string;url:string|null;excerpt?:string;date?:string};
type Candidate={id:string;name:string;reason:string};
type Suggestions={candidates:Candidate[];leads:{name:string;reason:string;query:string}[];keywords:string[];assisted:boolean};
type Review={id:string;query:string;requestedAt:string;expiresAt:string};
export type Catalogue={suggested?:Candidate[];sources:Source[];providers:Record<Provider,boolean>};
type Props={token:string;initialQuery?:string;catalogue:Catalogue;following:Set<string>;editor:boolean;onDone:(id?:string)=>void};
export function Discover({token,initialQuery="",catalogue,following,editor,onDone}:Props) {
  const [reviewing,reviewMode]=useState(false),[batch,batchMode]=useState(false);
  const [query,setQuery]=useState(initialQuery),[limit,setLimit]=useState(18);
  const [address,setAddress]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [results,setResults]=useState<Sample[]|null>(null);
  const [job,setJob]=useState("");
  const [suggestions,recommend]=useState<Suggestions|null>(null);
  const [review,showReview]=useState<Review|null>(null),[checked,check]=useState(false);
  const candidates=suggestions?.candidates??(!query.trim()?catalogue.suggested??[]:[]);
  async function prepare(){
    setBusy(true);setError("");setResults(null);check(false);
    try {showReview(await request<Review>(token,"/search-reviews","POST",{query:query.trim()}));}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  const [adding,showForm]=useState(false);
  const tags=new Map<string,number>();
  for (const s of catalogue.sources) for(const tag of new Set([...s.industries,...s.topics])) tags.set(tag,(tags.get(tag)??0)+1);
  const visible=catalogue.sources.filter(s=>filterSources(s,query));
  function search(q:string){reviewMode(false);showReview(null);recommend(null);setQuery(q);setLimit(18);setResults(null);setError("");}
  function open(url=""){reviewMode(false);showReview(null);setAddress(url);showForm(true);setError("");}
  async function send(path:string,data?:unknown) {
    setBusy(true);setError("");setResults(null);showReview(null);recommend(null);
    try {
      const result=await request<{id:string}>(token,path,"POST",data);
      if(path==="/investigations") setJob(result.id);
      else onDone(result.id);
    } catch(e){setError((e as Error).message);setBusy(false);}
  }
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,attempts=0;
    async function poll(){
      try {
        const r=await request<{state:string;result:Suggestions|{results:Sample[]}}>(token,"/investigations/"+job);
        if(!active)return;
        if(["created","active","retry"].includes(r.state) && ++attempts<150){timer=setTimeout(poll,1800);return;}
        if(r.state!=="completed" || !r.result)throw new Error("暂时没有取得样本。请检查公开地址是否可读，或联系管理员检查采集服务和额度。");
        if("results" in r.result)setResults(r.result.results);
        else if("candidates" in r.result)recommend(r.result);
      }catch(e){if(active)setError((e as Error).message);}
      if(active){setJob("");setBusy(false);}
    }
    void poll();return ()=>{active=false;clearTimeout(timer);};
  },[token,job]);
  return <div className="th-stack">
    <div className="th-row"><h1 className="th-grow">{reviewing?"核验中心":batch?"批量添加":adding?"添加信源":"发现信源"}</h1>
      {!batch&&!adding&&editor&&<Button disabled={busy} icon="check" onClick={()=>{reviewMode(!reviewing);setError("");}}>{reviewing?"返回信源池":"核验中心"}</Button>}
      {!reviewing&&!adding&&editor&&<Button disabled={busy} onClick={()=>{batchMode(!batch);setError("");}}>{batch?"返回信源池":"批量添加"}</Button>}
      {editor&&!batch&&!reviewing && <Button disabled={busy} icon={adding?"arrow-right":"plus"} variant={adding?"secondary":"primary"} onClick={()=>adding?showForm(false):open()}>{adding?"返回信源池":"添加网址"}</Button>}</div>
    {(busy||error) && <p role="status" className="th-hint">{error || (adding?"正在检查信源池、比较可用样本并核对关注条件…":"正在处理，请稍候…")}</p>}
    {reviewing?<Reviews token={token} editor={editor} search={search} trial={open} following={following}
      follow={id=>void send("/watches",{kind:"source",value:id})}/>:batch?<Batch token={token} done={onDone}/>:adding ? <>
      <Card title="添加信源"><SubmitSources token={token} initial={address} key={address} select={id=>void send("/watches",{kind:"source",value:id})}/>
      <Button variant="text" onClick={()=>onDone()}>查看我的监测</Button></Card>
    </> : <>
      <section className="ti-card ti-card--pad th-stack">
        <div className="th-row"><div className="th-grow"><Input aria-label="搜索信源" maxLength={120} value={query} disabled={busy} onChange={e=>search(e.target.value)} placeholder="搜索产业、主题词或信源名称"/></div>
          {editor && <Button variant="primary" icon="bell" disabled={!query.trim()||busy} onClick={()=>void send("/watches",{kind:"topic",value:query.trim()})}>关注此主题</Button>}</div>
        <div className="th-row">{[...tags].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([tag,n])=>
          <button className="ti-chip" aria-pressed={query===tag} key={tag} disabled={busy} onClick={()=>search(query===tag?"":tag)}>{tag} <span className="ti-count">{n}</span></button>)}</div>
        <p className="ti-muted">匹配现有及新增信源。</p>
        {editor&&<>
          <div className="th-row">
            <Button icon="sparkle" disabled={busy||!query.trim()} onClick={()=>void send("/investigations",{kind:"suggest",query:query.trim()})}>AI 发现信源</Button>
            <Button icon="search" disabled={busy||!catalogue.providers.yuanbao||!query.trim()||!!review} onClick={prepare}>核验元宝搜索{!catalogue.providers.yuanbao?" · 未连接":""}</Button>
            <Button icon="search" disabled={busy||!catalogue.providers.weknora||!query.trim()}
              onClick={()=>void send("/investigations",{kind:"lookup",provider:"weknora",query:query.trim()})}>WeKnora{!catalogue.providers.weknora?" · 未连接":""}</Button>
          </div>
        </>}
      </section>
      {review&&<Card title="核验本次元宝搜索">
        <p>将向腾讯元宝发送以下搜索词，查询近 30 天最多 10 条结果。可能产生费用，只授权本次搜索，10 分钟内有效。</p>
        <strong className="th-hint">{review.query}</strong>
        <small className="ti-muted">申请时间 {stamp(review.requestedAt)} · 截止时间 {stamp(review.expiresAt)}</small>
        <label><input type="checkbox" checked={checked} onChange={e=>check(e.target.checked)}/> 我已核对搜索词，允许本次外部查询</label>
        <div className="th-row">
          <Button variant="primary" disabled={!checked||busy} onClick={()=>void send("/investigations",
            {kind:"lookup",provider:"yuanbao",query:review.query,reviewId:review.id,confirmed:true})}>确认并搜索一次</Button>
          <Button disabled={busy} onClick={()=>showReview(null)}>取消搜索</Button>
        </div>
      </Card>}
      {!review&&(suggestions||candidates.length>0)&&<Card title={suggestions?(suggestions.assisted?"AI 推荐 · 待核验":"本地匹配 · 未使用模型"):"根据你的关注发现"}>
        {suggestions&&<Button variant="primary" onClick={()=>reviewMode(true)}>查看核验记录</Button>}
        {suggestions&&<p className="ti-muted">匹配词 · {suggestions.keywords.join("、")}</p>}
        {candidates.map(c=><div key={c.id} className="th-entry">
          <h3>{c.name}</h3><p>{c.reason}</p>
          <Button variant="text" disabled={busy} onClick={()=>search(c.name)}>在信源池核对</Button>
        </div>)}
        {suggestions?.leads.map(l=><div key={l.name} className="th-entry">
          <h3>{l.name} · 尚未核验</h3><p>{l.reason}</p><p className="ti-muted">建议检索词 · {l.query}</p>
          <Button variant="text" disabled={busy} onClick={()=>search(l.query)}>填入检索词</Button>
        </div>)}
        {!candidates.length&&!suggestions?.leads.length&&<p>暂无可推荐的信源，可尝试更具体的机构或技术名称。</p>}
      </Card>}
      {results && <Card title={"扩展结果 · "+results.length}>{results.map((s,i)=><div className="th-entry" key={i}>
        {s.url?<a className="ti-link" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>:<h3>{s.title}</h3>}<p>{s.excerpt}</p><small>{s.date}</small>
        {s.url?.startsWith("https://") && <Button variant="ghost" disabled={busy} onClick={()=>open(s.url!)}>核对网址</Button>}</div>)}</Card>}
      <h2>公共信源池 <span className="ti-num">{visible.length}</span></h2>
      {!visible.length && <p className="ti-muted">没有找到信源。可清空筛选条件，或直接关注主题。</p>}
      <SourceFilter sources={visible.slice(0,limit)} onPick={s=>editor && <Button disabled={busy||following.has(s.id)} icon={following.has(s.id)?"check":"plus"} onClick={()=>void send("/watches",{kind:"source",value:s.id})}>{following.has(s.id)?"已关注":"关注信源"}</Button>}/>
      {visible.length>limit && <Button onClick={()=>setLimit(limit+18)}>查看更多</Button>}
    </>}
  </div>;
}

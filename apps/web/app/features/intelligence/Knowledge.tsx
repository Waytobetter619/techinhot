import { useCallback,useEffect,useState } from "react";
import { Button,Card,Input,request,stamp } from "./ui";

type Doc={change:string|null;id:string;source:string;domain:string;published:string;channel:string;title:string;url:string;quote:string;
  action:string;qualifier:string;relation:string;related:string[]};
type Node={removed:number;id:number|null;name:string;kind:string;level:string;decision:string|null;finding:string;next:string;
  docs:Doc[];links:{target:string;count:number}[];history:{id:number;count:number;decision:string|null;created_at:string}[]};
type Board={analyzed:number;nodes:Node[];counts:{state:string;n:number;updated:string;due:string;papers:number;repos:number;full:number}[]};

export function Knowledge({token,editor}:{token:string;editor:boolean}) {
  const [data,set]=useState<Board>(),[error,warn]=useState(""),[busy,wait]=useState(false);
  const [query,search]=useState(""),[selected,choose]=useState(""),[focus,filter]=useState("");
  const refresh=useCallback(async()=>{
    wait(true);
    try { set(await request<Board>(token,"/knowledge"));warn(""); }
    catch{warn("图谱读取失败，请稍后重试。");}
    finally{wait(false);}
  },[token]);
  useEffect(()=>{void refresh();},[refresh]);
  const ready=data?.counts.find(s=>s.state==="ready"),retry=data?.counts.find(s=>s.state==="failed");
  const count=(state:string)=>data?.counts.find(s=>s.state===state)?.n??0;
  const [pending,only]=useState(false);
  const nodes=data?.nodes.filter(n=>(!pending||n.id&&!n.decision)&&n.name.toLowerCase().includes(query.trim().toLowerCase()))??[];
  const current=nodes.find(n=>n.name===selected)??nodes[0];
  const related=current?.links.some(l=>l.target===focus)?focus:"";
  async function review(decision:string) {
    wait(true);
    try{await request(token,"/knowledge/review","POST",{id:current?.id,decision});await refresh();}
    catch(err){warn((err as Error).message);wait(false);}
  }
  return <>
    <div className="th-row"><h1 className="th-grow">产业图谱</h1><Button onClick={refresh} disabled={busy}>刷新图谱</Button></div>
    {error&&<p role="alert">{error}</p>}
    {data&&<>
      <div className="th-hint th-stack">
        <p>近 90 天分析 {data.analyzed} 篇公开资讯 · {data.nodes.length} 个跨文档主题 · 按原文网址和标题去重</p>
        {data.counts.length>0&&<><h3>公开资料同步</h3>
          <progress aria-label="公开资料索引进度" style={{width:"100%"}} value={count("ready")} max={data.counts.reduce((n,s)=>n+s.n,0)||1}/>
          {ready?.updated&&<small>最近确认 · {stamp(ready.updated)}　资讯 {ready.n-ready.papers-ready.repos}（可用正文 {ready.full}） · 论文摘要 {ready.papers} · 仓库文档 {ready.repos}</small>}
          {retry?.due&&<small>下一次重试 · {stamp(retry.due)}</small>}</>}
        <p>{data.counts.length?"已建索引（含摘要）"+count("ready")+" · 排队 "+count("queued")+" · 索引中 "+count("indexing")+" · 待重试 "+count("failed")+" · 撤回中 "+count("removing"):"暂无 WeKnora 同步记录"}</p>
      </div>
      <div className="th-graph">
        <aside className="ti-card ti-card--pad th-stack">
          <label><input type="checkbox" checked={pending} onChange={e=>only(e.target.checked)}/> 仅待复核 · {data.nodes.filter(n=>n.id&&!n.decision).length}</label>
          <Input aria-label="查找主体或主题" placeholder="查找主体或主题" value={query} onChange={e=>{search(e.target.value);filter("");}}/>
          {nodes.map(n=><button key={n.name} aria-pressed={n===current} onClick={()=>{choose(n.name);filter("");}}>
            <span>{n.name} · {n.docs.length}</span><small>{n.decision??n.level}</small></button>)}
        </aside>
        {current?<Card title={current.name+" · "+current.kind}>
          <div className="th-row"><span className="ti-tag ti-tag--brand">{current.level}</span>
            <span>{current.decision?"已标记为"+current.decision:current.id?"待研判":"等待下一次自动研判"}</span></div>
          <p>{current.finding}</p><p className="th-hint">建议核查 · {current.next}</p>
          {editor&&current.id&&<div className="th-row">{["确认","跟进","误报"].map(d=>
            <Button disabled={busy||d===current.decision} key={d} onClick={()=>review(d)}>标记为{d}</Button>)}</div>}
          {current.history.length>0&&<p>较上一版新增 {current.docs.filter(d=>d.change==="新增").length} 篇，修订 {current.docs.filter(d=>d.change==="修订").length} 篇，移出 {current.removed} 篇。</p>}
          {current.history.map(h=><div key={h.id} className="ti-muted">{stamp(h.created_at)} · 历史证据 {h.count} 篇 · {h.decision??"未标记"}</div>)}
          <h3>共同出现的主体与主题</h3>
          <p className="ti-muted">连线表示共同出现，不代表合作。</p>
          <div className="th-map"><strong>{current.name}</strong><div>
            {current.links.length?current.links.map(l=><a href="#evidence" key={l.target} onClick={()=>filter(l.target)}>{l.target} · {l.count} 篇</a>):
              current.docs.map((d,i)=><a key={d.id} href={"#doc-"+i}>{d.source} · {d.action}</a>)}
          </div></div>
          <div id="evidence" className="th-row"><h3>证据时间线</h3>{related&&<Button onClick={()=>filter("")}>{related} × 显示全部</Button>}</div>
          {current.docs.map((d,i)=>(!related||d.related.includes(related))&&<article id={"doc-"+i} className="th-stack" key={d.id}>
            <div className="ti-muted">{stamp(d.published)} · {d.source} · {d.domain} · {d.channel}</div>
            <a href={d.url} target="_blank" rel="noopener noreferrer">{d.title} ↗</a>
            <p>{d.change&&<span className="ti-tag ti-tag--brand">{d.change}</span>} {d.relation} · {d.action} · {d.qualifier}</p>{d.title!==d.quote&&<blockquote>{d.quote}</blockquote>}
          </article>)}
        </Card>:<p>没有符合条件的主题。每个主题至少需要两篇去重后的公开资料。</p>}
      </div>
    </>}
  </>;
}

import {DeepResearch} from "./DeepResearch";
import {useEffect,useState} from "react";
import {Link,useSearchParams} from "react-router";
import type {ReportDetail} from "@aihot/contracts/site";
import {Button,Card,Input,request,stamp} from "./ui";
import type {Book} from "./Atlas";
import {organize} from "./evidence";

function Issue({edition,editor,token}:{edition:string;editor:boolean;token:string}){
  const [data,set]=useState<ReportDetail>(),[error,warn]=useState(false);
  const [q,search]=useState(""),[task,start]=useState(""),[query,remember]=useState(""),[message,notify]=useState("");
  const [busy,wait]=useState(false);
  useEffect(()=>{
    const ctrl=new AbortController();
    fetch("/api/site/reports/"+edition,{signal:ctrl.signal}).then(r=>r.ok?r.json():Promise.reject())
      .then(r=>{if(!ctrl.signal.aborted)set(r);}).catch(()=>{if(!ctrl.signal.aborted)warn(true);});
    return ()=>ctrl.abort();
  },[edition]);
  const all=data?[...data.highlights,...data.flashes,...data.sections.flatMap(s=>s.items)]:[];
  const items=all.filter((c,i)=>all.findIndex(a=>a.sourceUrl===c.sourceUrl)===i).filter(c=>c.available&&c.sourceUrl&&
    c.title.toLowerCase().includes(q.trim().toLowerCase())).map(c=>({title:c.title,url:c.sourceUrl!}));
  const groups=organize(items);
  return <Card title={"本期取证 · "+edition}>
    {editor&&<form className="th-row" onSubmit={async e=>{
      e.preventDefault();wait(true);start("");notify("");
      try{
        const r=await request<{id:string}>(token,"/investigations","POST",{kind:"research",scope:"public",edition,knowledge:false,query:query.trim()});
        start(r.id);
      }catch{notify("无法提交研究，请稍后重试。");}finally{wait(false);}
    }}>
      <Input aria-label="本期问题" value={query} maxLength={300} placeholder="仅检索本期引用的材料" onChange={e=>{start("");remember(e.target.value);}} disabled={busy}/>
      <Button type="submit" disabled={!data||busy||query.trim().length<2}>本期提问</Button>
      <small>问题与命中材料交给站点模型，计入团队用量。</small>
    </form>}
    {message&&<p role="alert">{message}</p>}
    {task&&<DeepResearch token={token} query={query} task={task} knowledge={false} publishable/>}
    <Input value={q} onChange={e=>search(e.target.value)} placeholder="按本期标题筛选公司、产品或技术"/>
    {!data?<p>{error?"本期材料不可用":"正在读取原刊…"}</p>:<>
      {groups.map(g=><article key={g.stage}><b>{g.stage} · {g.domains} 个域名</b><p>{g.gap}</p>
        {g.claims.map(c=><p key={c.ref}>[{c.ref}] {c.qualifier} · {c.quote}</p>)}</article>)}
      <p>本期可用引文 · {items.length} 条</p>
      {items.map((c,i)=><p key={i}><a className="ti-link" href={c.url} target="_blank" rel="noreferrer">[{i+1}] {c.title} ↗</a></p>)}
    </>}
    <Link to="/team?view=ask" className="ti-link">切换到全部知识 →</Link>
  </Card>;
}

export function Ask({token,editor,linked,packs}:{packs:{id:string;name:string}[];token:string;editor:boolean;linked:boolean}){
  const [params]=useSearchParams(),edition=params.get("edition");
  const [input,edit]=useState(""),[q,ask]=useState(""),[range,change]=useState(params.get("pack")||"public");
  const pack=["public","address","personal","all"].includes(range)?"":range;
  const scope=pack?"personal":range;
  const [task,start]=useState(""),[busy,wait]=useState(false),[error,alert]=useState(""),[kb,include]=useState(false);
  async function research(){
    const query=(input||q).trim();
    if(busy||query.length<2)return;
    if(scope!=="public"&&!window.confirm("选定范围包含个人监测。问题和命中的个人原文将交给站点模型。确认继续？"))return;
    wait(true);alert("");start("");ask(query);edit("");
    try{
      const job=await request<{id:string}>(token,"/investigations","POST",{kind:"research",query,scope,...(pack?{pack}:{}),knowledge:kb&&scope==="all"});
      start(job.id);
    }catch(e){alert((e as Error).message);}finally{wait(false);}
  };
  const [book,set]=useState<Book>(),[err,warn]=useState(false);
  const issue=edition&&/^(daily|weekly|monthly)\/[0-9W-]{6,10}$/.test(edition)?edition:"";
  useEffect(()=>{
    if(issue)return;
    let live=true;
    set(undefined);warn(false);
    request<Book>(token,"/industry/atlas?"+new URLSearchParams({question:q,scope,...(pack?{pack}:{})}))
      .then(r=>{if(live)set(r);}).catch(()=>{if(live)warn(true);});
    return ()=>{live=false;};
  },[scope,pack,q,token,issue]);
  function submit(text:string){include(false);start("");alert("");ask(text.trim().slice(0,300));edit("");}
  if(issue)return <Issue editor={editor} token={token} key={issue} edition={issue}/>;
  const p=q?book?.page:null;
  const risk=/风险|复核|否认|疑点|预期/.test(q),multi=/多源|多个来源|交叉/.test(q);
  const sections=p?.sections.filter(s=>risk?/计划|否认|延期|待核实/.test(s.status):
    multi?new Set(s.evidence.map(x=>URL.parse(x.url)?.hostname).filter(Boolean)).size>1:true).slice(0,6);
  return <div className="th-stack decision-book">
    <div className="journey-ask ti-card th-stack">
      <div className="th-row"><h1 className="th-grow">知识问答</h1>
        <select className="ti-input" disabled={busy} aria-label="问答范围" value={range} onChange={e=>{change(e.target.value);start("");include(false);ask("");alert("");}}>
          <option value="all">全部可见材料</option><option value="personal">个人监测</option><option value="public">公开情报</option><option value="address">个人网址</option>
          {packs.map(p=><option value={p.id} key={p.id}>包 · {p.name}</option>)}
        </select></div>
      <form className="th-row" onSubmit={e=>{e.preventDefault();if(kb)void research();else submit(input);}}>
        <Input disabled={busy} aria-label="输入问题" value={input} onChange={e=>edit(e.target.value)} maxLength={300} placeholder="例如，OpenAI 有哪些最新进展？"/>
        <Button type="submit" variant="primary" disabled={busy||!input.trim()}>{kb?"联合研究":"查找证据"}</Button>
      </form>
      {editor&&<div className="th-row">
        <Button icon="sparkle" variant="primary" disabled={busy||(input||q).trim().length<2} onClick={research}>{busy?"提交中…":"深度研究"}</Button>
        {linked?<label><input type="checkbox" disabled={busy||scope!=="all"} checked={kb} onChange={e=>{include(e.target.checked);start("");}}/> 深度研究时检索团队知识库{scope!=="all"?"（需选择全部可见材料）":""}</label>:<small>此团队未绑定 WeKnora</small>}
        <small>深度研究会将问题与命中材料交给站点模型，计入团队用量。团队知识库片段单列，不送模型。</small>
      </div>}
      {error&&<p role="alert">{error}</p>}
      <div className="th-row">{book?.list.slice(0,4).map(n=><Button disabled={busy} key={n.key} onClick={()=>submit(n.name+" 有哪些进展？")}>{n.name.length>30?n.name.slice(0,29)+"…":n.name}</Button>)}</div>

    </div>
    {task?<DeepResearch publishable={scope==="public"} key={task} token={token} query={q} task={task} knowledge={kb}/>:busy?<p role="status">提交研究任务…</p>:err?<p role="alert">知识页读取失败，请稍后重试。</p>:!book?<p aria-busy="true">查找可引用的材料…</p>:
      book.comparison?<Card title="对照证据">
        {book.comparison.length<2&&<p>未找到双方可核对的材料，暂无法比较。</p>}
        {book.comparison.map(side=><article key={side.name}><h3>{side.name}</h3>
          {side.docs.map(d=><p key={d.url}>{stamp(d.at)} · {d.source} <a className="ti-link" target="_blank" rel="noreferrer" href={d.url}>{d.title} ↗</a></p>)}</article>)}
      </Card>:!p?(q||!book.total?<p>未找到同时满足条件的证据。</p>:null):
      <Card title={q}>
        {(!risk&&!multi||!!sections?.length)&&<p>{p.summary}</p>}
        {sections?.length?sections.map((s,i)=><article key={i}><b>{s.stage}{s.stage!==s.status?" · "+s.status:""} · {s.count} 篇</b>
          {s.evidence.map(e=><p key={e.url}>{e.quote!==e.title?e.quote:""} <a href={e.url} target="_blank" rel="noreferrer" className="ti-link">{stamp(e.at)} · {e.title} ↗</a></p>)}</article>):
          <p>当前没有足够的事件证据支持这项判断。</p>}
        <details><summary>查看引用与时间线</summary>{p.docs.map(d=><p key={d.id}>{stamp(d.at)} · {d.source} <a className="ti-link" href={d.url} target="_blank" rel="noreferrer">{d.title} ↗</a></p>)}</details>
        <div className="th-row">
          <Button onClick={()=>submit(p.name+" 有哪些风险？")}>哪些需要复核？</Button>
          <Button onClick={()=>submit(p.name+" 有哪些多源报道？")}>多源印证</Button>
          <Link className="ti-link" to={"/team?view=wiki&page=atlas&q="+encodeURIComponent(p.name)+"&scope="+scope+(pack?"&pack="+pack:"")}>查看知识页 →</Link>
          <Link className="ti-link" to={"/team?view=sources&topic="+encodeURIComponent(p.name)}>加入监测草稿 →</Link>
        </div>
      </Card>}
  </div>;
}

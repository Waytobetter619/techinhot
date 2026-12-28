import {useEffect,useState} from "react";
import {Link} from "react-router";
import {Button,Card,stamp,request} from "./ui";

type Evidence={entities?:string[];events?:string[];link?:{document:string;chunk:string};id:string;source:string;channel:string;at:string;quote:string;title:string;url:string;version:string;offset:number;indexed?:string};
type Research={indexStatus?:string;claims:{kind:string;text:string;refs:string[]}[];refs:Evidence[];terms:string[];
  remote:{title:string;excerpt:string;document?:string;chunk?:string;url:string|null}[];at:string;status:string;kbStatus:string};

export function DeepResearch({token,query,task,knowledge,publishable}:{publishable:boolean;token:string;query:string;task:string;knowledge:boolean}){
  const [saved,show]=useState(""),[message,notify]=useState("");
  const [result,set]=useState<Research>(),[error,fail]=useState("");
  useEffect(()=>{
    if(!task)return;
    let active=true,timer:ReturnType<typeof setTimeout>,tries=0;
    const poll=async()=>{
      try{
        const r=await request<{state:string;result?:Research}>(token,"/investigations/"+task);
        if(!active)return;
        if(["active","created","retry"].includes(r.state)&&++tries<144){timer=setTimeout(poll,1800);return;}
        if(!r.result||r.state!=="completed")throw Error("研究未完成，请检查团队额度、模型或任务状态。");
        set(r.result);
      }catch(e){if(active)fail((e as Error).message);}
    };
    void poll();
    return ()=>{active=false;clearTimeout(timer);};
  },[task,token]);
  if(error)return <p role="alert">{error}</p>;
  if(!result)return <div role="status" className="th-hint">正在检索多源材料、生成研判并逐条校对引文…</div>;
  const r=result,domains=new Set(r.refs.map(e=>new URL(e.url).hostname));
  return <Card title={query}>
    <div className="th-row"><span className="ti-tag ti-tag--brand">{r.status}</span>
      <small>{stamp(r.at)} · {r.refs.length} 份材料 · {domains.size} 个域名 · {r.claims.length} 条研判</small></div>
    {!!r.refs.length&&<div className="th-row">
      <Button onClick={()=>window.print()}>打印或保存个人 PDF</Button>
      {publishable&&(saved?<Link className="ti-link" to={"/team?view=reports&id="+saved}>编辑团队报告 →</Link>:
        <Button onClick={async()=>{
          if(!window.confirm("把问题、研判及当前公开证据保存给团队？保存的快照会保留原文引文。"))return;
          try{show((await request<{id:string}>(token,"/investigations/"+task+"/report","POST")).id);notify("");}
          catch{notify("未保存，请检查引用是否仍然有效。");}
        }}>保存为团队报告</Button>)}
      {message&&<span role="alert">{message}</span>}
    </div>}
    {r.indexStatus&&<div className="th-row">
      <span className="ti-tag ti-tag--brand">{r.indexStatus}</span>
      <small>知识索引命中 {r.refs.filter(e=>e.link).length} 份 · 关联实体或事件 {r.refs.filter(e=>e.entities?.length||e.events?.length).length} 份</small>
    </div>}
    <small>检索词　{r.terms.join(" · ")}</small>
    {domains.size<2&&<p className="th-hint">当前原文不足两个域名，缺少跨来源印证。</p>}
    {r.claims.map((c,i)=><article key={i}>
      <strong>{c.kind}</strong>　{c.text}
      <div className="th-row">{c.refs.map(id=><Button key={id} variant="text" onClick={()=>{
        const el=document.getElementById("evidence-"+id);if(el instanceof HTMLDetailsElement){el.open=true;el.focus();el.scrollIntoView({block:"center"});}
      }}>[{id}] {r.refs.find(x=>x.id===id)?.source} ↘</Button>)}</div>
    </article>)}
    <small>不同网站可能转载同一消息。</small>
    <h3>引用依据</h3>
    {r.refs.map(e=><details id={"evidence-"+e.id} key={e.id} tabIndex={-1}>
      <summary>[{e.id}] {e.channel}{e.link?" · WeKnora":""} · {e.title}</summary>
      {!!e.entities?.length&&<p>相关实体　{e.entities.join("、")}</p>}
      {!!e.events?.length&&<p>事件检索线索　{e.events.join(" / ")}</p>}
      {e.link&&<small style={{overflowWrap:"anywhere"}}>WeKnora 文档 {e.link.document} · 片段 {e.link.chunk}</small>}
      <blockquote>{e.quote}</blockquote>
      <small>{e.source} · {e.at?stamp(e.at)+" · ":""}版本 {e.version.slice(0,12)} · 规范化文本位置 {e.offset}{e.indexed?" · 索引于 "+stamp(e.indexed):""}</small>
      <p><a target="_blank" rel="noreferrer" className="ti-link" href={e.url.includes("#")?e.url:e.url+"#:~:text="+encodeURIComponent(e.quote.slice(0,85))}>打开原文 ↗</a></p>
    </details>)}
    {knowledge&&<section className="th-stack">
      <h3>WeKnora 团队资料 · {r.kbStatus} · {r.remote.length} 条片段</h3>
      <small>团队知识库结果单独列出，不发送给生成模型。</small>
      {r.remote.map((h,i)=><details key={i}><summary>{h.title}</summary>
        <blockquote>{h.excerpt}</blockquote><small>文档 {h.document||"未提供"} · 片段 {h.chunk||"未提供"}</small>
        {h.url&&<p><a className="ti-link" href={h.url} target="_blank" rel="noreferrer">打开原文 ↗</a></p>}
      </details>)}
    </section>}
    <Link to="/team?view=wiki&page=graph" className="ti-link">查看产业图谱与知识同步状态 →</Link>
  </Card>;
}

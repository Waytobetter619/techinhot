import {useEffect,useRef,useState} from "react";
import {Link,useLocation,useNavigationType} from "react-router";
import {useTeam} from "../intelligence/session";
import {Button,request,stamp} from "../intelligence/ui";

type Row={id?:string;key?:string;title:string;url?:string;summary:string;source?:string;observed?:string;score?:number;tags?:string[];examples?:{id:string;title:string}[]};
type Group={total:number;items:Row[]|null};
type Data={news:Group&{sources:string[]|null};knowledge:Group&{libs:{id:string;name:string}[]};market:{packs:Row[];sources:Row[]}};
type Section="news"|"knowledge"|"packs"|"sources";
const defaults={scope:"all",days:"0",source:"",order:"match",library:"all",packs:"",sources:""};
const names={news:"资讯",packs:"信源包",sources:"信源",knowledge:"知识"};
export function WorkspaceSearch(){
  const {session}=useTeam();
  return session?<Search key={session.token} token={session.token} editor={session.account.role==="editor"}/>:null;
}
function Search({token,editor}:{token:string;editor:boolean}){
  const [query,type]=useState(""),[q,set]=useState(""),[data,show]=useState<Data>();
  const [filters,filter]=useState(defaults),[error,fail]=useState(""),[busy,lock]=useState(false);
  const [selected,pick]=useState<{section:Section;item:Row}>(),[task,choose]=useState("");
  const [marked,mark]=useState(false);
  const results=useRef<HTMLDialogElement>(null),drawer=useRef<HTMLDialogElement>(null),input=useRef<HTMLInputElement>(null);
  const seq=useRef(0),returnKey=useRef(""),{key}=useLocation(),navigation=useNavigationType();
  const [recent,remember]=useState<string[]>([]);
  const [saving,save]=useState(false);
  const historySeq=useRef(0);
  async function history(action?:{remove:string}|{clear:true}){
    const id=++historySeq.current;
    save(!!action);
    try{
      const rows=await request<string[]>(token,"/search/history",action?"POST":"GET",action);
      if(id===historySeq.current){remember(rows);fail("");}
    }catch{if(id===historySeq.current)fail(action?"未能删除搜索记录":"未能读取搜索记录");}
    finally{if(id===historySeq.current)save(false);}
  }
  function open(initial=""){
    if(!results.current?.open)results.current?.showModal();
    choose(document.querySelector<HTMLElement>("[data-monitor-task]")?.dataset.monitorTask??"");
    if(initial)type(initial);
    if(!data)void history();
    input.current?.focus();
  }
  function close(){
    historySeq.current++;remember([]);save(false);
    seq.current++;returnKey.current="";drawer.current?.close();results.current?.close();lock(false);
    type("");set("");filter(defaults);show(undefined);pick(undefined);fail("");
  }
  function leave(){
    returnKey.current=key;drawer.current?.close();results.current?.close();pick(undefined);
  }
  useEffect(()=>{
    if(navigation==="POP"&&returnKey.current===key){returnKey.current="";open();}
    else if(results.current?.open)close();
  },[key]);
  useEffect(()=>{
    const listener=(e:Event)=>open((e as CustomEvent<string>).detail);
    window.addEventListener("workspace-search",listener);
    return ()=>window.removeEventListener("workspace-search",listener);
  },[]);
  async function search(term:string,f=defaults,section:"news"|"knowledge"|"all"="all",offset=0){
    if(!term.trim())return;
    const id=++seq.current;set(term.trim());lock(true);fail("");filter(f);
    if(section==="all"){historySeq.current++;save(false);show(undefined);}
    try{
      const {order,days,source,scope,library}=f;
      const next=await request<Data>(token,"/search","POST",{q:term.trim(),order,scope,days,source,library,section,offset,...(scope==="task"?{task}:{})});
      if(id!==seq.current)return;
      if(section==="all")show(next);
      else show(prev=>!prev?prev:{...prev,[section]:{...next[section],items:[...(offset?prev[section].items??[]:[]),...next[section].items??[]]}});
    }catch(e){if(seq.current===id){fail((e as Error).message);show(undefined);}}finally{if(seq.current===id)lock(false);}
  }
  function select(label:string,field:keyof typeof defaults,options:string[][]){
    return <select aria-label={label} className="ti-input" value={filters[field]} disabled={busy}
      onChange={e=>{
        const f={...filters,[field]:e.target.value};
        if(field==="packs"||field==="sources"){filter(f);return;}
        if(field==="scope"||field==="days")f.source="";
        void search(q,f,field==="library"?"knowledge":"news");
      }}>{options.map(([v,n])=><option key={v} value={v}>{n}</option>)}</select>;
  }
  function column(section:Section){
    if(!data)return;
    const list=section==="packs"||section==="sources"?data.market[section]:null;
    const page=section==="news"||section==="knowledge"?data[section]:null;
    const items=list?list.filter(r=>!filters[section as "packs"|"sources"]||r.tags?.includes(filters[section as "packs"|"sources"])):(page?.items??[]);
    const tags=[...new Set(list?.flatMap(r=>r.tags??[])??[])];
    return <section key={section} className="ws-column"><h2>{names[section]} · {page?.total??items.length}</h2>
      <div className="ws-filters">{section==="news"?<>
        {select("资讯范围","scope",[["all","全部可见"],["mine","仅我的关注"],...(task?[["task","仅当前任务"]]:[])])}
        {select("资讯排序","order",[["match","相关度"],["new","最新"]])}
        {select("资讯时间","days",[["0","全部时间"],["1","近 24 小时"],["7","近 7 天"],["30","近 30 天"],["365","近一年"]])}
        {select("资讯来源","source",[["","全部来源"],...(data.news.sources??[]).map(s=>[s,s])])}
      </>:section==="knowledge"?select("知识范围","library",[["all","全部知识库"],["public","平台知识库"],["mine","个人知识库"],...data.knowledge.libs.map(l=>[l.id,l.name])]):
        select(names[section]+"标签",section,[["","全部标签"],...tags.map(t=>[t,t])])}</div>
      {!items.length&&<p className="ti-muted">无结果，请修改关键词</p>}
      {items.map((r,i)=><button className="ws-hit" type="button" key={i}
        onClick={()=>{mark(false);pick({section,item:r});drawer.current?.showModal();}}>
        <strong>{r.title}</strong>
        <small>{section==="packs"?r.id?"我的信源包":"精选信源包":r.source}{section==="sources"&&r.score!=null?" · "+r.score+" 分":""}{r.observed?" · "+stamp(r.observed):""}</small>
      </button>)}
      {page&&page.total>items.length&&(section==="news"||section==="knowledge")&&<Button disabled={busy} onClick={()=>search(q,filters,section,items.length)}>更多{names[section]}</Button>}
    </section>;
  }
  const r=selected?.item;
  return <div className="ti-app ws-header">
    <button className="ti-input ws-trigger" type="button" onClick={()=>open()} aria-label="全站搜索">搜索资讯、信源包、信源和知识…</button>
    <dialog className="bp-review ws-search" aria-label="统一搜索" ref={results} onCancel={e=>{e.preventDefault();close();}}>
      <form className="ws-form" onSubmit={e=>{e.preventDefault();void search(query);}}>
        <input className="ti-input" ref={input} aria-label="全站关键词" autoComplete="off" maxLength={80} placeholder="输入关键词" value={query} onChange={e=>type(e.target.value)}/>
        <Button type="submit" variant="primary" disabled={!query.trim()||busy}>搜索</Button><Button onClick={close}>关闭搜索</Button>
      </form>
      {busy&&<p role="status">查询中…</p>}{error&&<p role="alert">{error}</p>}
      {!busy&&!data&&recent.length>0&&<section aria-label="最近搜索">
        <div className="th-row"><strong className="th-grow">最近搜索</strong><Button disabled={saving} onClick={()=>void history({clear:true})}>清空记录</Button></div>
        <div className="ws-recent">{recent.map(t=><span key={t}>
          <button type="button" disabled={saving} onClick={()=>{type(t);void search(t);}}>{t}</button>
          <button type="button" disabled={saving} aria-label={"删除搜索词 "+t} onClick={()=>void history({remove:t})}>×</button>
        </span>)}</div>
      </section>}
      {data&&<div className="ws-columns">{(["news","packs","sources","knowledge"] as const).map(column)}</div>}
    </dialog>
    <dialog className="bp-review ws-detail" ref={drawer} aria-label="搜索结果详情">
      <div className="th-stack"><div className="th-row"><b className="th-grow">{selected&&names[selected.section]}</b><Button onClick={()=>drawer.current?.close()}>返回结果</Button></div>
      {r&&<><h2>{r.title}</h2><small>{r.source} {r.observed&&stamp(r.observed)}</small><p>{r.tags?.join(" · ")}</p><p>{r.summary}</p>
        {r.examples?.map(n=><Link className="ti-link" key={n.id} onClick={leave} to={"/items/"+encodeURIComponent(n.id)}>{n.title}</Link>)}
        {selected?.section==="packs"&&<div className="th-row">
          {editor&&<Link className="ti-btn ti-btn--primary" onClick={leave} to={"/team?view=sources&"+(r.id?"edit="+r.id:"custom="+r.key)}>编辑</Link>}
          {editor&&<Link className="ti-link" onClick={leave} to={"/team?view=monitor&"+(r.id?"target="+r.id:"preset="+r.key)}>订阅</Link>}
        </div>}
        {selected?.section==="sources"&&editor&&<Button disabled={marked} onClick={()=>request(token,"/shortlist","POST",{id:r.id,save:true}).then(()=>mark(true)).catch(e=>fail(e.message))}>{marked?"已加入我的列表":"加入我的列表"}</Button>}
        {r.url&&<a className="ti-link" href={r.url} target="_blank" rel="noreferrer">查看原文 ↗</a>}
        {selected?.section==="knowledge"&&r.key&&<Link className="ti-link" onClick={leave} to={"/team?view=wiki&page=atlas&scope=all&q="+encodeURIComponent(r.title)}>深入阅读</Link>}
      </>}</div>
    </dialog>
  </div>;
}

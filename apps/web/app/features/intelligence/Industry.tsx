import {TraceTimeline,type Chain} from "./TraceTimeline";
import { useEffect,useState } from "react";
import {Link,useLocation} from "react-router";
import { Button,Card,Input,request,stamp } from "./ui";

type Entity={name:string;entity_key:string;kind:string;aliases:string[];documents:number;url:string};
type Event={record_key:string;event_key:string;actor:string|null;stage:string;category:string;status:string;
  title:string;source:string;url:string;revision:number;personal:boolean;published_at:string|null;processed_at:string;
  confidence:string;quote:string;evidence_field:string;amount:number|null;currency:string|null;
  capacity:number|null;capacity_unit:string|null;time_expression:string|null;
  details:{trigger:string;place:string|null;metric:string|null;round:string|null;amount_text:string|null;capacity_text:string|null;modifier:string|null;partners:string[]};
  citations:{title:string;source:string;url:string;published_at:string|null;revision:number;quote:string}[];
  related:{key:string;name:string;kind:string}[]};
type Ledger={summary:{entities:number;events:number;mentions:number;documents:number};entities:Entity[];events:Event[]};
const empty={q:"",scope:"all",kind:"",category:"",status:""};
const lists={
  scope:["全部来源","公开资讯","个人监测"],
  kind:["全部实体","企业","机构","人物","技术","产品","地区","产业"],
  category:["全部事件","投资扩产","投融资","技术研发","产品发布","商业合作","招投标","人才招聘","政策监管","生产交付"],
  status:["全部状态","来源陈述","计划或预期","中止或延期","否认或未实现","待核实"]
};

export function Industry({token,pack}:{token:string;pack?:string}){
  const {state}=useLocation();
  const [filters,setFilters]=useState({...empty,scope:pack?"personal":"all",q:typeof state?.entity==="string"?state.entity:""}),[offset,page]=useState(0),[data,setData]=useState<Ledger>();
  const [entities,toggle]=useState(false),[error,warn]=useState(""),[tick,reload]=useState(0);
  useEffect(()=>{
    let active=true;
    warn("");setData(undefined);
    const timer=setTimeout(()=>{
      const query=new URLSearchParams({...filters,...(pack&&filters.scope==="personal"?{pack}:{}),offset:String(offset)});
      request<Ledger>(token,"/industry?"+query).then(r=>{if(active)setData(r);})
        .catch(()=>{if(active)warn("台账读取失败，请重试。");});
    },200);
    return ()=>{active=false;clearTimeout(timer);};
  },[token,filters,offset,tick,pack]);
  function change(patch:Partial<typeof empty>){
    setFilters(f=>({...f,...patch}));page(0);
  }
  const total=data?(entities?data.summary.entities:data.summary.events):0;
  return <>
    <div className="th-row"><h1 className="th-grow">产业台账</h1>
      {pack&&<Link className="ti-link" to={"/team?view=mine&pack="+pack}>返回信源包</Link>}
      <Link className="ti-link" to={"/team?view=wiki&page=atlas&q="+encodeURIComponent(filters.q)+"&scope="+filters.scope+(pack&&filters.scope==="personal"?"&pack="+pack:"")}>打开知识页 ↗</Link>
      <Button onClick={()=>reload(n=>n+1)}>刷新台账</Button></div>
    <PublicTraces token={token}/>
    <section className="ti-card ti-card--pad th-stack">
      <Input aria-label="查找实体或别名" placeholder="输入企业、技术、产品或别名，如 CATL" value={filters.q}
        maxLength={120} onChange={e=>change({q:e.target.value})}/>
      <div className="th-grid">{(Object.keys(lists) as (keyof typeof lists)[]).map(key=>
        <select className="ti-input" key={key} aria-label={lists[key][0]} value={filters[key]} onChange={e=>change({[key]:e.target.value})}>
          {lists[key].map((v,i)=><option key={v} value={key==="scope"?["all","public","personal"][i]:i?v:""}>{key==="scope"&&i===2&&pack?"当前信源包":v}</option>)}
        </select>)}</div>
      <div className="th-row">
        <Button variant={!entities?"primary":"secondary"} onClick={()=>{page(0);toggle(false);}}>事件线索 {data?.summary.events}</Button>
        <Button variant={entities?"primary":"secondary"} onClick={()=>{page(0);toggle(true);}}>实体名录 {data?.summary.entities}</Button>
        <Button variant="text" onClick={()=>change(empty)}>清空筛选</Button>
        {data&&<span className="ti-muted">{data.summary.documents} 篇资料 · {data.summary.mentions} 条原文提及</span>}
      </div>
      <p className="ti-muted">线索按同一事实、主体和状态归并，金额不可直接相加。</p>
    </section>
    {error?<p role="alert">{error}</p>:!data?<p aria-busy="true">正在查询台账…</p>:!total?
      <p className="th-hint">当前条件下没有匹配项。新资料将在下一轮处理后显示。</p>:entities?
      <div className="th-grid">{data.entities.map(i=><Card key={i.entity_key} title={i.name}>
        <p>{i.kind} · {i.documents} 篇资料</p>
        <p className="ti-muted">原文写法 · {i.aliases.join("、")}</p>
        <div className="th-row"><Button variant="text" onClick={()=>{change({q:i.name,kind:i.kind});toggle(false);}}>查看相关事件</Button>
          <a className="ti-link" target="_blank" rel="noreferrer" href={i.url}>最近出处 ↗</a></div>
      </Card>)}</div>:
      data.events.map(e=><Card key={e.record_key+e.event_key} title={(e.actor??"主体待核实")+" · "+e.stage}>
        <div className="th-row"><span className="ti-tag ti-tag--brand">{e.category}</span>
          <strong>{e.status}</strong><span>{e.confidence}</span>
          <span className="ti-muted">{e.personal?"个人监测":"公开资讯"} · {e.source} · {e.published_at?stamp(e.published_at):"发布日期未知"} · 版本 {e.revision} · 提取于 {stamp(e.processed_at)}</span></div>
        <div className="th-row">
          {e.details.place&&<b>地区线索 · {e.details.place}</b>}
          {e.details.round&&<b>{e.details.round}</b>}
          {e.amount!=null&&<b>金额 · {e.details.modifier}{e.details.amount_text}（{e.amount.toLocaleString("zh-CN")} {e.currency}）</b>}
          {e.capacity!=null&&<b>{e.details.metric} · {e.details.capacity_text}</b>}
          {e.time_expression&&<b>提及时间 · {e.time_expression}</b>}
        </div>
        <div className="th-hint">{e.evidence_field==="title"?"标题":"摘要"}摘录 · {e.quote}</div>
        <div className="th-row">{e.related.map(i=><button key={i.key} className="ti-chip" onClick={()=>change({q:i.name,kind:i.kind})}>
          {e.details.partners.includes(i.key)?"合作方线索":i.kind} · {i.name}</button>)}</div>
        <a className="ti-link" href={e.url} target="_blank" rel="noreferrer">{e.title} ↗</a>
        {e.citations?.length>1&&<details>
          <summary>同一线索的其他报道（{e.citations.length-1}）</summary>
          {e.citations.slice(1).map((ref,index)=><div key={index} className="th-hint">
            <a className="ti-link" target="_blank" rel="noreferrer" href={ref.url}>{ref.title} ↗</a>
            <p>{ref.source} · {ref.published_at?stamp(ref.published_at):"发布日期未知"} · 版本 {ref.revision}</p>
            <p>{ref.quote}</p>
          </div>)}
        </details>}
      </Card>)}
    {data&&total>25&&<div className="th-row"><Button disabled={!offset} onClick={()=>page(offset-25)}>上一页</Button>
      <span>{offset+1} – {Math.min(total,offset+25)} / {total}</span>
      <Button disabled={offset+25>=total} onClick={()=>page(offset+25)}>下一页</Button></div>}
  </>;
}

function PublicTraces({token}:{token:string}){
  const [open,toggle]=useState(false),[page,go]=useState(1);
  const [result,set]=useState<{chains:Chain[];hasMore:boolean}>(),[error,fail]=useState("");
  useEffect(()=>{
    if(!open)return;
    let active=true;set(undefined);fail("");
    request<{chains:Chain[];hasMore:boolean}>(token,"/industry/traces?page="+page)
      .then(r=>{if(active)set(r);}).catch(()=>{if(active)fail("读取失败，请重新展开。");});
    return ()=>{active=false;};
  },[open,page,token]);
  return <details className="ti-card ti-card--pad" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary className="cursor-pointer">跨渠道研判 · 论文、GitHub 与公开报道</summary>
    {open&&<div className="th-stack">
      {error||(!result?"正在读取…":!result.chains.length?"本页公开报道暂无三渠道证据链。":null)}
      {result?.chains.map(c=><TraceTimeline key={c.origin+c.repo} chain={c}/>)}
      <div className="th-row">{page>1&&<Button onClick={()=>go(page-1)}>上一页</Button>}
        {result?.hasMore&&<Button onClick={()=>go(page+1)}>下一页</Button>}</div>
    </div>}
  </details>;
}

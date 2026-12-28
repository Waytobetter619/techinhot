import {useEffect,useState} from "react";
import {Button,Input,request,stamp} from "./ui";

type Item={name:string;key:string;kind:string;count:number};
type Edge=Item&{relation:string};
type News={at:string;url:string;source:string;title:string};
type Citation=News&{personal:boolean;id:string;change:string;events:{id:string;stage:string;status:string;quote:string;role:string}[];
  edges:Edge[];links:{url:string;title:string}[]};
export type Book={comparison?:{name:string;docs:News[]}[];kinds:string[];list:Item[];total:number;page:null|Item&{summary:string;synced:boolean;removed:number;
  sections:{stage:string;status:string;role:string;count:number;evidence:{url:string;at:string;title:string;quote:string}[]}[];
  highlights:(News&{qualifier:string})[];related:Edge[];docs:Citation[];history:{id:number;at:string;count:number}[]}};
const empty={q:"",key:"",kind:"",via:"",offset:0};

export function Atlas({token,initial="",range="public",pack=""}:{token:string;pack?:string;initial?:string;range?:string}){
  const [scope,change]=useState(["all","personal","address"].includes(range)?range:"public"),[f,update]=useState({...empty,q:initial});
  const [data,set]=useState<Book>(),[busy,wait]=useState(false),[err,warn]=useState(false);
  const [trail,remember]=useState<typeof f[]>([]);
  useEffect(()=>{
    let active=true;
    wait(true);warn(false);
    const timer=setTimeout(()=>{
      const params=new URLSearchParams({...f,scope,...(pack&&scope==="personal"?{pack}:{}),offset:String(f.offset)});
      request<Book>(token,"/industry/atlas?"+params).then(b=>{if(active)set(b);})
        .catch(()=>{if(active){set(undefined);warn(true);}}).finally(()=>{if(active)wait(false);});
    },180);
    return ()=>{active=false;clearTimeout(timer);};
  },[token,f,scope,pack]);
  function reset(patch:Partial<typeof empty>){
    set(undefined);remember([]);update({...empty,...patch});
  }
  function follow(key:string){
    remember(t=>[...t.slice(-9),f]);update({...empty,key});
  }
  const p=data?.page;
  const neighbors=p?.related??[];
  const via=neighbors.find(e=>e.key===f.via);
  return <section className="th-stack atlas" aria-busy={busy}>
    <div className="th-row"><h2 className="th-grow">自动知识页</h2>
      <Button disabled={busy} icon="refresh" onClick={()=>update({...f})}>刷新知识页</Button>
    </div>
    <div className="atlas-controls">
      <Input aria-label="搜索知识页" value={f.q} onChange={e=>reset({q:e.target.value,kind:f.kind})} maxLength={120} placeholder="搜索企业、技术、别名或论文编号"/>
      <select className="ti-input" aria-label="知识类型" value={f.kind} onChange={e=>reset({kind:e.target.value})}>
        <option value="">全部类型</option>{(data?.kinds??(f.kind?[f.kind]:[])).map(k=><option key={k}>{k}</option>)}</select>
      <select className="ti-input" aria-label="知识范围" value={scope} onChange={e=>{change(e.target.value);reset({});}}>
        <option value="public">公开知识</option><option value="personal">{pack?"当前信源包":"仅我的监测"}</option><option value="address">个人网址</option><option value="all">合并查看</option></select>
    </div>
    {err?<p role="alert">知识页暂时无法读取，请刷新重试。</p>:!data?<p>整理证据中…</p>:<div className="th-graph">
      <aside className="ti-card">
        <p className="ti-muted">目录 · {data.total} 页{data.total>60?"，显示前 60 页":""}</p>
        {data.list.map(n=><button key={n.key} aria-pressed={p?.key===n.key} onClick={()=>update({...f,key:n.key,via:"",offset:0})}>
          <span>{n.name}<small>　{n.kind}</small></span><b>{n.count}</b></button>)}
      </aside>
      {!p?<p>没有匹配的知识页。请检查搜索词与资料范围。</p>:<div className="th-stack">
        <div className="ti-card ti-card--pad th-stack">
          <div className="th-row"><span className="ti-tag ti-tag--brand">{p.kind}</span>
            <small className="ti-muted">{scope!=="public"?"个人视图 · 不写入公共版本":p.synced?"已编译 · "+stamp(p.history[0]?.at):"实时证据 · 等待归档"}</small>
            {!!trail.length&&<Button variant="text" onClick={()=>{update(trail.at(-1)!);remember(trail.slice(0,-1));}}>返回上页</Button>}
          </div>
          <h2>{p.name}</h2>
          {f.via&&<Button onClick={()=>update({...f,via:"",offset:0})}>取消关系筛选 · {via?.name}</Button>}
          <p>{p.summary}</p>
          {p.highlights.map((d,i)=><div key={d.url}>
            <small className="ti-muted">{i===0?"最近动态":"需关注"} · {stamp(d.at)} · {d.qualifier}</small>
            <div><a className="ti-link" href={d.url} target="_blank" rel="noreferrer">{d.title} ↗</a></div>
          </div>)}
          {p.history.length>0&&<details><summary>版本记录 · 上一版有 {p.removed} 条资料已移出</summary>
            {p.history.map(h=><p key={h.id}>{stamp(h.at)} · {h.count} 条证据</p>)}
            <small>只保留旧版证据指纹，已撤回内容不会重新展示。</small></details>}
        </div>
        {!!p.sections.length&&<section className="ti-card ti-card--pad th-stack">
          <h3>专题脉络 · {p.sections.length} 类线索</h3>
          <small>按主体角色、事件阶段和状态归纳。展开对照最早与最近的证据，同类记录可能涉及不同事件。</small>
          {p.sections.map((s,i)=><details key={p.key+i} open={i===0}>
            <summary>{s.stage} · {s.role}{s.stage!==s.status?" · "+s.status:""} · {s.count} 篇</summary>
            {s.evidence.map(e=><p key={e.url}><a className="ti-link" href={e.url} target="_blank" rel="noreferrer" title={e.title}>{stamp(e.at)} ↗ </a>{e.quote}</p>)}
          </details>)}
        </section>}
        {!!neighbors.length&&<section className="ti-card ti-card--pad th-stack">
          <h3>关系图谱 · {neighbors.length} 个对象</h3>
          <small className="ti-muted">同文提及不代表合作。</small>
          <div className="atlas-links">{neighbors.map(n=><div key={n.key}>
            <button type="button" onClick={()=>follow(n.key)}>{n.name} ↗</button>
            <small>{n.kind} · {n.relation}</small>
            <Button variant="text" onClick={()=>update({...f,via:n.key,offset:0})}>{n.count} 篇</Button>
          </div>)}</div>
        </section>}
        <section className="ti-card ti-card--pad th-stack">
          <h3>事件与原文 · {p.count}</h3>
          {p.docs.map(d=><article className="th-stack" key={d.id}>
            <small>{d.change} {d.personal?"个人监测":"公开"} · {d.source} · {stamp(d.at)}</small>
            <a href={d.url} target="_blank" rel="noreferrer">{d.title} ↗</a>
            {d.events.map(e=><div key={e.id}><b>{e.role} · {e.stage}{e.stage!==e.status?" · "+e.status:""}</b><p>{e.quote}</p></div>)}
            {d.links.map((l,i)=><a key={i} href={l.url} target="_blank" rel="noreferrer">{l.title} ↗</a>)}
            <div className="th-row">{d.edges.slice(0,8).map((e,i)=><button key={i} className="ti-chip" onClick={()=>follow(e.key)}>{e.name} · {e.relation}</button>)}</div>
          </article>)}
          {(p.count>20||f.offset>0)&&<div className="th-row">
            <Button disabled={!f.offset} onClick={()=>update({...f,offset:f.offset-20})}>上一页</Button>
            <Button disabled={f.offset+20>=p.count} onClick={()=>update({...f,offset:f.offset+20})}>下一页</Button>
          </div>}
        </section>
      </div>}
    </div>}
  </section>;
}

import {useEffect,useRef,useState} from "react";
import {Button,Input,request,filterSources,type Source} from "./ui";

const fields={title:"标题",body:"正文",keywords:"关键词",summary:"摘要",author:"作者"};
const modes={any:"包含任一",all:"包含全部",exclude:"排除任一"};
const scopes={inherit:"继承全包",stack:"叠加全包",independent:"独立筛选",off:"关闭筛选"};
type Group={field:keyof typeof fields;mode:keyof typeof modes;words:string[]};
type Override={id:string;mode:keyof typeof scopes;tags:string[];rules:Group[]};
export type Settings={requests?:string[];global?:Group[];overrides?:Override[]};
export type Example={title:string;url:string;reason?:{basic:boolean;pinned:boolean;mode:keyof typeof scopes;term?:string;groups?:(Group&{ok:boolean;matched:string[]})[]}};
export function Evidence({row}:{row:Example}){
  const r=row.reason;
  return <div><a className="ti-link" href={row.url} target="_blank" rel="noreferrer">{row.title} ↗</a>
    {r&&<div className="ti-muted">{r.pinned?"单独收录":r.mode==="off"?"本来源关闭筛选":<>
      {scopes[r.mode]} · {!r.basic?"未命中主题词":r.term?"主题词命中 "+r.term:"无主题词限制"}
      {r.groups?.map((g,i)=><div key={i}>{g.ok?"通过":"排除"} · {fields[g.field]}{modes[g.mode]}「{g.words.join("、")}」 · {g.matched.length?"命中 "+g.matched.join("、"):"未命中"}</div>)}
    </>}</div>}
  </div>;
}
const words=(s:string)=>[...new Set(s.split(/[，,、；;\n]/).map(w=>w.trim()).filter(Boolean))];
function Tokens({label,value,update}:{label:string;value:string[];update:(v:string[])=>void}){
  const [raw,set]=useState(value.join("、"));
  useEffect(()=>{if(JSON.stringify(words(raw))!==JSON.stringify(value))set(value.join("、"));},[value,raw]);
  return <Input aria-label={label} placeholder={label} value={raw} onChange={e=>{set(e.target.value);update(words(e.target.value));}}/>;
}
function Groups({rows,set}:{rows:Group[];set:(rows:Group[])=>void}){
  const patch=(i:number,p:Partial<Group>)=>set(rows.map((g,j)=>i===j?{...g,...p}:g));
  return <>
    {rows.map((g,i)=><div className="th-row" key={i}>
      <select aria-label="筛选字段" className="ti-input" value={g.field} onChange={e=>patch(i,{field:e.target.value as Group["field"]})}>{Object.entries(fields).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
      <select aria-label="命中逻辑" className="ti-input" value={g.mode} onChange={e=>patch(i,{mode:e.target.value as Group["mode"]})}>{Object.entries(modes).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
      <Tokens label="关键词，逗号分隔" value={g.words} update={v=>patch(i,{words:v})}/>
      <Button onClick={()=>set(rows.filter((_,j)=>j!==i))}>移除规则</Button>
    </div>)}
    <Button disabled={rows.length>=12} onClick={()=>set([...rows,{field:"title",mode:"any",words:[]}])}>＋ 添加规则{rows.length?"（同时满足）":""}</Button>
  </>;
}
export function Rules({value,items,update}:{value:Settings;items:{id:string;name:string}[];update:(s:Settings)=>void}){
  const [target,set]=useState("");
  const selected=items.find(s=>s.id===target);
  const row:Override=value.overrides?.find(o=>o.id===target)??{id:target,mode:"inherit",tags:[],rules:[]};
  const patch=(p:Partial<Override>)=>update({...value,overrides:[...(value.overrides??[]).filter(o=>o.id!==target),{...row,...p}]});
  return <section className="th-stack">
    <div className="th-row"><b>筛选规则与标签</b>
      <select className="ti-input" aria-label="规则范围" value={selected?.id??""} onChange={e=>set(e.target.value)}>
        <option value="">全信源包</option>{items.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select></div>
    {selected?<div key={target} className="th-stack">
      <Tokens label="自定义标签（选填）" value={row.tags} update={tags=>patch({tags})}/>
      <select className="ti-input" aria-label="单源策略" value={row.mode} onChange={e=>patch({mode:e.target.value as Override["mode"]})}>
        {Object.entries(scopes).map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select>
      {["stack","independent"].includes(row.mode)&&<Groups rows={row.rules} set={rules=>patch({rules})}/>}
    </div>:<Groups rows={value.global??[]} set={global=>update({...value,global})}/>}
  </section>;
}
type Mark={source_id:string};
export function SourceList({sources,token,add,selected,market}:{market?:{query:string;matches:{id:string;score:number|null;reason:string;examples:{id:string;title:string}[]}[]};sources:Source[];token:string;add:(id:string)=>void;selected:string[]}){
  const [list,set]=useState<Mark[]>([]),[filter,search]=useState(""),[sort,order]=useState(market?"score":"week"),[only,toggle]=useState(false);
  const [source,view]=useState<Source>(),[error,fail]=useState("");
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{let active=true;request<Mark[]>(token,"/shortlist").then(r=>{if(active)set(r);}).catch(()=>{if(active)fail("我的列表暂时不可用");});return ()=>{active=false;};},[token]);
  const saved=(id:string)=>list.some(r=>r.source_id===id);
  async function mark(id:string){
    try{set(await request<Mark[]>(token,"/shortlist","POST",{id,save:!saved(id)}));fail("");}
    catch(e){fail((e as Error).message);}
  }
  const evidence=(id:string)=>market?.matches.find(m=>m.id===id);
  const visible=sources.filter(s=>(!only||saved(s.id))&&filterSources(s,filter)).sort((a,b)=>sort==="score"?(evidence(b.id)?.score??-1)-(evidence(a.id)?.score??-1):sort==="week"?(b.listed_week??0)-(a.listed_week??0):a.name.localeCompare(b.name,"zh"));
  return <section className="th-stack">
    <div className="th-row"><Button aria-pressed={!only} onClick={()=>toggle(false)}>全部信源</Button>
      <Button aria-pressed={only} onClick={()=>toggle(true)}>我的列表 · {list.length}</Button>
      <select aria-label="信源排序" className="ti-input" value={sort} onChange={e=>order(e.target.value)}>{market&&<option value="score">推荐度</option>}<option value="week">近 7 天发文量</option><option value="name">名称</option></select></div>
    {!market&&<Input aria-label="筛选公共信源" placeholder="搜索信源、产业或标签" value={filter} onChange={e=>search(e.target.value)}/>}
    {error&&<p role="alert">{error}</p>}
    <div className="bp-sources">{visible.map(s=><div className="th-row" key={s.id}>
      <label><input type="checkbox" checked={selected.includes(s.id)} onChange={()=>add(s.id)}/>{s.name}</label>
      {market&&<small>{filterSources(s,market.query)?"模糊匹配":"AI 推荐"}{evidence(s.id)?.score!=null?" · "+evidence(s.id)?.score+" 分":""}</small>}
      <Button variant="text" onClick={()=>{view(s);dialog.current?.showModal();}}>详情 · {s.listed_week??0} 篇</Button>
    </div>)}{!visible.length&&(only?"列表暂无匹配信源":"没有匹配的信源")}</div>
    <dialog ref={dialog} aria-label="信源详情" className="bp-review" style={{marginRight:0,height:"100dvh",maxHeight:"100dvh",width:"min(420px,100%)"}}>
      {source&&<div className="th-stack"><div className="th-row"><h2 className="th-grow">{source.name}</h2><Button onClick={()=>dialog.current?.close()}>关闭</Button></div>
        <p>{[...source.industries,...source.topics].join(" · ")}</p><b>近 7 天收录 {source.listed_week??0} 篇</b>
        {evidence(source.id)&&<><p>{evidence(source.id)?.reason}</p>
          {evidence(source.id)?.examples.map(n=><a key={n.id} className="ti-link" href={"/items/"+encodeURIComponent(n.id)} target="_blank" rel="noreferrer">{n.title} ↗</a>)}</>}
        <Button onClick={()=>mark(source.id)}>{saved(source.id)?"从我的列表移除":"加入我的列表"}</Button>
        <Button onClick={()=>{add(source.id);dialog.current?.close();}}>{selected.includes(source.id)?"从草稿移除":"加入当前草稿"}</Button>
      </div>}</dialog>
  </section>;
}
type Status={id?:string;url:string;state:string;source?:{id:string;name:string}};
export function SubmitSources({token,initial,select,pending,batch}:{pending?:(id:string)=>void;batch?:boolean;token:string;initial:string;select:(id:string)=>void}){
  const [text,set]=useState(initial),[rows,show]=useState<Status[]>([]),[error,fail]=useState(""),[busy,lock]=useState(false);
  async function submit(){
    lock(true);fail("");
    try{show(await request<Status[]>(token,"/source-requests","POST",{urls:text.split(/\n/).map(v=>v.trim()).filter(Boolean)}));}
    catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  return <section className="th-stack">
    <textarea className="ti-input" aria-label={batch?"批量信源地址":"信源地址"} value={text} rows={4} onChange={e=>{set(e.target.value);show([]);}} placeholder="每行一个 HTTPS 地址，最多 50 个"/>
    <Button disabled={busy||!text.trim()} onClick={submit}>提交信源地址</Button>
    {error&&<p role="alert">{error}</p>}
    {rows.map((r,i)=><div key={i} style={{overflowWrap:"anywhere"}}>{r.url} · {r.source?<Button onClick={()=>select(r.source!.id)}>已收录，加入 {r.source.name}</Button>:
      ({pending:"等待管理员核验",duplicate:"本批重复",invalid:"地址无效",rejected:"未通过",approved:"已核验"} as Record<string,string>)[r.state]}{pending&&r.state==="pending"&&r.id&&<Button onClick={()=>pending(r.id!)}>核验后加入此包</Button>}</div>)}
  </section>;
}

function readable(tree:unknown):string{
  if(!tree||typeof tree!=="object")return "";
  const t=tree as {op:string;children?:unknown[];field:string;value:string};
  if(t.children)return (t.op==="NOT"?"排除 ":"")+t.children.map(readable).join(t.op==="OR"?" 或 ":" 且 ");
  const labels:Record<string,string>={title:"标题",ti:"论文标题",au:"作者",cat:"学科",all:"关键词",keyword:"关键词",topic:"标签",
    org:"组织",repo:"仓库",stars:"星标",language:"语言",pushed:"最近更新",excerpt:"摘要",id:"论文 ID"};
  return (labels[t.field]??t.field)+" "+({gte:"≥",lte:"≤",eq:"=",contains:"包含"} as Record<string,string>)[t.op]+" "+t.value;
}
type Demand={id:string;state:string;stage?:string;watch_id?:string;reason?:string;name?:string;failures?:number;payload:{url?:string;operation?:string;where?:unknown}};
export function PendingSources({token,ids,update,select}:{token:string;ids:string[];update:(ids:string[])=>void;select:(id:string)=>void}){
  const [rows,set]=useState<Demand[]>([]),[error,fail]=useState("");
  async function read(){
    try{const data=await request<Demand[]>(token,"/source-requests");if(Array.isArray(data))set(data);}
    catch(e){fail((e as Error).message);}
  }
  useEffect(()=>{void read();},[token,ids.join(",")]);
  return <details><summary>信源申请与检索条件 · {rows.length} 项{ids.length?" · 当前包待核验 "+ids.length+" 项":""}</summary>
    <Button onClick={read}>刷新处理进度</Button>{error&&<p role="alert">{error}</p>}
    {rows.map(r=><div className="th-row" style={{overflowWrap:"anywhere"}} key={r.id}>
      <span>{r.name||r.payload.url||r.payload.operation} · {r.stage==="active"?(r.failures?"采集异常":r.watch_id?"已启用":"已移除"):
        r.stage==="failed"?r.reason:r.stage==="review"?"等待管理员审批":r.state==="rejected"?"已驳回":"等待处理"}</span>
      {r.payload.where!=null&&<details><summary>查看检索条件</summary>{readable(r.payload.where)}</details>}
      {ids.includes(r.id)?<Button onClick={()=>update(ids.filter(id=>id!==r.id))}>移出待核验列表</Button>:
        r.watch_id?<Button onClick={()=>select(r.watch_id!)}>加入此包</Button>:r.state==="pending"&&<Button onClick={()=>update([...ids,r.id])}>核验后加入此包</Button>}
    </div>)}</details>;
}

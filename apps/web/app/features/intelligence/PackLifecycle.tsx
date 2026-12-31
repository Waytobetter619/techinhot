import {useEffect,useState} from "react";
import {Button,Input,request} from "./ui";
import {Evidence,type Example} from "./PackTools";

export type Impact={stamp:string;version:number;notes:number;monitoring:boolean;watches:number;
  dependents:{kind:string;name:string;remaining:number;paused:boolean}[]};
export function consequences(i:Impact,remove=false){
  return [i.monitoring?(remove?"结束监测，保留历史结果":"监测从下一期使用新配置"):"",
    ...(i.dependents??[]).map(d=>(d.kind==="brief"?"简报":"知识库")+"「"+d.name+"」"+
      (remove?(d.remaining?"保留其他 "+d.remaining+" 个包":d.kind==="brief"?"暂停，等待补选信源包":"解除自动入库"):"后续使用新配置")),
    "保留历史结果和 "+i.notes+" 版笔记"].filter(Boolean).join("\n");
}
type Comparison={previous:number;current:number;added:number;removed:number;changes:(Example & {accepted:boolean})[]|null};
export function Replay({token,id,version}:{token:string;id:string;version:number}){
  const [days,range]=useState(30),[data,show]=useState<Comparison>(),[busy,lock]=useState(false),[error,fail]=useState("");
  async function run(offset=0){
    lock(true);fail("");
    try{
      const result=await request<Comparison>(token,"/packs/"+id+"/refilter?days="+days+"&version="+version+"&offset="+offset);
      show({...result,changes:[...(offset&&data?.changes||[]),...(result.changes??[])]});
    }catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  return <div className="th-stack"><div className="th-row">
    <select aria-label="重筛历史范围" className="ti-input" value={days} disabled={busy} onChange={e=>{range(+e.target.value);show(undefined);}}>
      {[7,30,90,365,3650].map(d=><option key={d} value={d}>{d===3650?"近 10 年":"近 "+d+" 天"}</option>)}</select>
    <Button disabled={busy} onClick={()=>run()}>按当前规则重筛历史</Button></div>
    {error&&<p role="alert">{error}</p>}
    {data&&<><strong>旧版 {data.previous} 条 → 当前 {data.current} 条 · 新增 {data.added} · 排除 {data.removed}</strong>
      {data.changes?.map(r=><details key={r.url}><summary>{r.accepted?"新增":"排除"} · {r.title}</summary><Evidence row={r}/></details>)}
      {(data.changes?.length??0)<data.added+data.removed&&<Button disabled={busy} onClick={()=>run(data.changes?.length)}>更多差异</Button>}</>}
  </div>;
}
type Task={id:string;kind:"brief"|"library";name:string;revision:number;paused:boolean;pack_ids:string[];outputs:{bucket:string;hits:number}[]|null};
type Result={url:string;title:string;source:string;excerpt:string;revised:boolean};
export function Bindings({token,packs}:{token:string;packs:{id:string;name:string}[]}){
  const [tasks,set]=useState<Task[]>([]),[name,title]=useState(""),[kind,type]=useState("brief"),[edit,pick]=useState<Task>();
  const [selected,choose]=useState<string[]>([]),[error,fail]=useState(""),[busy,lock]=useState(false);
  const [output,open]=useState<{id:string;day:string;rows:Result[];more:boolean}>();
  async function refresh(){
    const items=await request<Task[]>(token,"/dependencies");
    if(Array.isArray(items))set(items);
  }
  useEffect(()=>{void refresh().catch(e=>fail(e.message));},[token,packs]);
  function change(t?:Task){pick(t);choose(t?.pack_ids??[]);title(t?.name??"");type(t?.kind??"brief");}
  async function save(){
    lock(true);fail("");
    try{
      await request(token,"/dependencies","POST",{name,kind,packs:selected,edit:edit&&{id:edit.id,revision:edit.revision}});
      await refresh();change();
    }catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  async function read(id:string,day:string,offset=0){
    lock(true);fail("");
    try{
      const rows=await request<Result[]>(token,"/dependencies/"+id+"?day="+day+"&offset="+offset);
      open({id,day,rows:[...(offset&&output?output.rows:[]),...rows.slice(0,50)],more:rows.length>50});
    }catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  return <details className="ti-card ti-card--pad">
    <summary>关联简报与个人知识库 · {tasks.length}</summary>
    <div className="th-stack">{tasks.map(t=><section key={t.id} className="bp-result">
      <div className="th-row"><b>{t.name}</b>{t.paused?"等待补选信源包":t.pack_ids.map(id=>packs.find(p=>p.id===id)?.name).join("、")}
      <Button onClick={()=>change(t)}>调整关联</Button></div>
      {t.outputs?.map(r=><Button key={r.bucket} disabled={busy} onClick={()=>read(t.id,r.bucket)}>{r.bucket} · {r.hits} 条</Button>)}
      {output?.id===t.id&&<><h3>{output.day}</h3>
        {output.rows.map((r,i)=><details key={i}><summary>{r.title} · {r.source}</summary><p>{r.excerpt}</p>
          <a href={r.url} target="_blank" rel="noreferrer">{r.revised?"原文已修订":"查看原文"} ↗</a></details>)}
        {output.more&&<Button disabled={busy} onClick={()=>read(t.id,output.day,output.rows.length)}>查看更多</Button>}</>}
    </section>)}
    {!!packs.length&&<><div className="bp-fields">
      <select aria-label="关联类型" className="ti-input" disabled={!!edit} value={kind} onChange={e=>type(e.target.value)}>
        <option value="brief">每日简报</option><option value="library">个人知识库 · 自动积累原文索引</option></select>
      <Input aria-label="关联名称" disabled={!!edit} maxLength={80} placeholder="名称" value={name} onChange={e=>title(e.target.value)}/></div>
      <div className="th-row">{packs.map(p=><label key={p.id}><input type="checkbox" checked={selected.includes(p.id)} onChange={e=>choose(e.target.checked?[...selected,p.id]:selected.filter(id=>id!==p.id))}/>{p.name}</label>)}</div>
      <div className="th-row"><Button disabled={!name.trim()||!selected.length||busy} onClick={save}>{edit?"确认调整并恢复":"创建关联"}</Button>
        {edit&&<Button onClick={()=>change()}>取消</Button>}</div></>}
    {error&&<p role="alert">{error}</p>}</div>
  </details>;
}

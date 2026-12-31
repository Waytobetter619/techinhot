import {useEffect,useState} from "react";
import {Button,Card,Input,request,stamp} from "./ui";

type Pack={id:string;name:string;version:number};
const labels={hour:"每小时",day:"每日",week:"每周一",fortnight:"每两周周一",month:"每月 1 日"};
type Task={pack_id:string;cadence:keyof typeof labels;due:string;paused:boolean};
type Edition={id:string;pack_id:string;pack_name:string;pack_version:number;initial:boolean;review:boolean;from_time:string;until_time:string;unread:boolean;hits:number};
type Entry={is_update:boolean;citations:{url:string;source:string}[]|null;title:string;url:string;source:string;published:string;received_at:string;revised:boolean};
type State={tasks:Task[];editions:Edition[]};

export function Deliveries({token,editor,packs,preset,refresh,targetId}:{targetId:string;token:string;editor:boolean;packs:Pack[];preset?:{key:string;name:string};refresh:()=>Promise<void>}){
  const [state,set]=useState<State>({tasks:[],editions:[]}),[target,pick]=useState(targetId),[days,range]=useState(7);
  const [cadence,repeat]=useState("day"),[time,at]=useState("09:00"),[error,fail]=useState(""),[busy,lock]=useState(false);
  const [preview,show]=useState<{hits:number;samples:string[]|null}>(),[active,open]=useState("");
  const [items,list]=useState<Entry[]>([]),[more,next]=useState(false);
  const free=packs.filter(p=>!state.tasks.some(m=>m.pack_id===p.id));
  const [subscribed,done]=useState(false);
  const featured=!subscribed&&preset;
  const existing=!!targetId&&state.tasks.some(t=>t.pack_id===targetId);
  const pack=existing?undefined:featured?{id:preset.key,name:preset.name,version:1}:free.find(p=>p.id===target)??free[0];
  const [hour,minute]=time.split(":").map(Number);
  const spec={version:pack?.version,days,cadence,hour,minute};
  const current=state.editions.find(r=>r.id===active);
  useEffect(()=>{
    let alive=true;
    request<State>(token,"/deliveries").then(r=>{if(alive&&r?.tasks)set(r);}).catch(e=>{if(alive)fail(e.message);});
    return ()=>{alive=false;};
  },[token]);
  async function perform(fn:()=>Promise<void>){
    lock(true);fail("");try{await fn();}catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  async function read(id:string,offset=0){
    const rows=await request<Entry[]>(token,"/editions/"+id+"?offset="+offset);
    open(id);next(rows.length>50);list([...(offset?items:[]),...rows.slice(0,50)]);
    if(editor&&!offset){
      await request(token,"/editions/"+id+"/read","POST",{});
      set(s=>({...s,editions:s.editions.map(e=>e.id===id?{...e,unread:false}:e)}));
    }
  }
  const selected=state.tasks.find(t=>t.pack_id===current?.pack_id);
  async function change(t:Task,review=false){
    const row=await request<{edition?:string}>(token,"/deliveries/"+t.pack_id,"PATCH",{paused:!t.paused,review});
    set(await request<State>(token,"/deliveries"));
    if(row.edition)await read(row.edition);
  }
  async function create(){
    const row=await request<{id:string}>(token,featured?"/presets/subscribe":"/deliveries/"+pack!.id,"POST",featured?{key:featured.key,schedule:spec}:spec);
    if(featured){done(true);await refresh();}
    set(await request<State>(token,"/deliveries"));pick("");show(undefined);await read(row.id);
  }
  return <Card title="定时监测">
    {error&&<p role="alert">{error}</p>}
    {existing&&<p>此信源包已有监测任务。</p>}
    {editor&&pack&&<details open={!!featured||!!targetId||state.tasks.length===0}>
      <summary>创建监测任务</summary>
      <fieldset className="th-stack" disabled={busy} onChange={()=>show(undefined)}>
        <div className="bp-fields">
          {featured?<b>订阅精选包 · {featured.name}</b>:<label>信源包<select className="ti-input" value={pack.id} onChange={e=>pick(e.target.value)}>{free.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          <label>首期回看<select className="ti-input" value={days} onChange={e=>range(+e.target.value)}>
            <option value="1">近 24 小时</option><option value="7">近 7 天</option><option value="30">近 30 天</option><option value="0">仅后续新增</option></select></label>
          <label>站内提醒<select className="ti-input" value={cadence} onChange={e=>repeat(e.target.value)}>
            {Object.entries(labels).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
          {cadence==="hour"?<label>每小时第几分钟<Input type="number" min={0} max={59} value={minute} onChange={e=>at("00:"+e.target.value.padStart(2,"0"))}/></label>:
            <label>北京时间<Input type="time" value={time} onChange={e=>at(e.target.value)}/></label>}
        </div>
        <div className="th-row"><Button disabled={!time} onClick={()=>perform(async()=>show(await request(token,featured?"/presets/preview":"/deliveries/"+pack.id+"/preview","POST",featured?{key:featured.key,schedule:spec}:spec)))}>预览首期</Button>
          <Button disabled={!time} variant="primary" onClick={()=>perform(create)}>确认创建</Button></div>
        {preview&&<div role="status">首期 {preview.hits} 条{preview.samples?.map((t,i)=><p key={i}>{t}</p>)}</div>}
      </fieldset>
    </details>}
    <div className="bp-columns">
      <div className="th-stack">{state.tasks.map(t=>{
        const issues=state.editions.filter(e=>e.pack_id===t.pack_id);
        return <div key={t.pack_id} className="th-row">
          <Button disabled={busy||!issues.length} onClick={()=>perform(()=>read(issues[0].id))}>{packs.find(p=>p.id===t.pack_id)?.name} · {t.paused?"沉睡中":"更新中"}{issues.some(e=>e.unread)&&<span style={{color:"#d43b43"}} aria-label="有未读">●</span>}</Button>
        </div>;
      })}</div>
      <div className="th-stack">
        {!!state.editions.length&&<select aria-label="监测历史" className="ti-input" value={active} onChange={e=>{const id=e.target.value;if(id)void perform(()=>read(id));}}>
          <option value="">查看历史结果</option>
          {state.editions.map(e=><option key={e.id} value={e.id}>{e.unread?"● ":""}{e.pack_name} · {e.initial?"首期 ":e.review?"沉睡回看 ":""}{stamp(e.until_time)} · {e.hits} 条</option>)}
        </select>}
        {current&&<><b data-monitor-task={selected?.pack_id}>{current.pack_name} · v{current.pack_version}</b>
          {selected&&<div className="th-row">
            <small>{selected.paused?"沉睡中":"下次更新 "+stamp(selected.due)}</small>
            {editor&&<Button disabled={busy} onClick={()=>perform(()=>change(selected))}>{selected.paused?"唤醒":"暂停"}</Button>}
            {editor&&selected.paused&&<Button variant="text" disabled={busy} onClick={()=>perform(()=>change(selected,true))}>回看并唤醒</Button>}
          </div>}
          <small>{current.review?"沉睡回看 · ":""}{stamp(current.from_time)} — {stamp(current.until_time)} · {current.hits} 条</small>
          {!items.length&&<p>{current.hits?"原文已不可见":"本期没有新增资讯"}</p>}
          {items.map(r=><div key={r.url}>{r.is_update&&<b>事实更新 · </b>}<a className="ti-link" href={r.url} target="_blank" rel="noreferrer">{r.title} ↗</a>
            <div className="ti-muted">{r.source} · 原文 {stamp(r.published)}{r.revised?" · 原文已修订":""}</div>
            {!!r.citations?.length&&<details><summary>其他出处 · {r.citations.length}</summary>
              {r.citations.map((c,i)=><p key={i}><a className="ti-link" href={c.url} rel="noreferrer" target="_blank">{c.source} ↗</a></p>)}</details>}</div>)}
          {more&&<Button disabled={busy} onClick={()=>perform(()=>read(active,items.length))}>查看更多</Button>}
        </>}
      </div>
    </div>
  </Card>;
}

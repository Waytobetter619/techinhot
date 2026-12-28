import {useEffect,useState} from "react";
import {Link,useSearchParams} from "react-router";
import type {Library} from "./PackEditor";
import {Button,Card,request,stamp} from "./ui";

type Note={version:number;pack_version:number;saved_at:string;body:string;citations:string[]};
type Ref={key:string;source:string;url:string;title:string;excerpt:string;level:string;revision:number;published:string|null};
type Edition={notes:Note[];name:string;version:number;day:string;items:{at:string;refs:Ref[]}[]};

export function PackBrief({token,packs,editor}:{editor:boolean;token:string;packs:Library["items"]}){
  const [params,set]=useSearchParams();
  const pack=params.get("pack")??packs[0]?.id,day=params.get("day")??"";
  const [text,edit]=useState(""),[refs,choose]=useState<string[]>([]),[busy,wait]=useState(false),[message,notify]=useState("");
  const [edition,load]=useState<Edition>(),[failed,warn]=useState(false);
  useEffect(()=>{
    if(!pack)return;
    let live=true;
    request<Edition>(token,"/brief?pack="+encodeURIComponent(pack)+(day?"&day="+encodeURIComponent(day):""))
      .then(e=>{if(live)load(e);}).catch(()=>{if(live)warn(true);});
    return ()=>{live=false;};
  },[pack,day,token]);
  if(!pack)return <Link to="/team?view=sources" className="ti-link">选择信源后查看包内日报 →</Link>;
  const live=new Map(edition?.items.flatMap(g=>g.refs).map(r=>[r.key,r]));
  const latest=edition?.notes[0];
  async function save(){
    if(!edition||busy)return;
    wait(true);
    try{
      const n=await request<Note>(token,"/packs/"+pack+"/notes","POST",{day:edition.day,version:latest?.version??0,
        packVersion:edition.version,body:text,citations:refs});
      load({...edition,notes:[n,...edition.notes]});edit("");choose([]);notify("已保存 v"+n.version);
    }catch(e){notify((e as Error).message);}finally{wait(false);}
  }
  return <Card title="信源包日报">
    <div className="th-row">
      <select className="ti-input" aria-label="选择信源包" value={pack} onChange={e=>set({view:"brief",pack:e.target.value,day})}>
        {packs.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <input type="date" aria-label="日报日期" className="ti-input" value={day||edition?.day||""} onChange={e=>set({view:"brief",pack,day:e.target.value})}/>
      <Link className="ti-link" to={"/team?view=mine&pack="+pack}>监测明细</Link>
      <Link className="ti-link" to={"/team?view=ask&pack="+pack}>在包内提问</Link>
      <Link className="ti-link" to="/daily">公共日报</Link>
    </div>
    {failed?<p role="alert">无法读取这份日报，请重新选择信源包或日期。</p>:!edition?<p>正在核对原文…</p>:!edition.items.length?
      <p>当日没有符合条件的材料，未出刊。</p>:<>
      <div className="th-row"><small>{edition.day} · 北京时间 · 按当前配置 v{edition.version} 汇总 · {edition.items.length} 组 · {edition.items.flatMap(g=>g.refs).length} 篇</small>
        <Button onClick={()=>window.print()}>打印或保存 PDF</Button></div>
      {edition.items.map(g=><article key={g.refs[0]!.url}>
        <h3>{g.refs[0]!.title}</h3><p>{g.refs[0]!.excerpt}</p>
        {g.refs.map(r=><p key={r.url}><small>{r.level} · {r.source} · 版本 {r.revision} · {r.published?stamp(r.published):"收录于 "+stamp(g.at)}</small> <a className="ti-link" href={r.url} target="_blank" rel="noreferrer">{r.title} ↗</a>
          {editor&&<label> <input type="checkbox" disabled={busy} checked={refs.includes(r.key)} onChange={e=>choose(e.target.checked?[...refs,r.key]:refs.filter(k=>k!==r.key))}/> 引用</label>}</p>)}
      </article>)}
    </>}
    {edition&&<section className="th-stack">
      <h3>个人研判笔记</h3>
      {editor&&<>
        <textarea aria-label="研判笔记" className="ti-input" rows={4} value={text} disabled={busy} maxLength={12000} onChange={e=>edit(e.target.value)} placeholder="写下判断或待核实的问题"/>
        <div className="th-row"><Button disabled={busy||!text.trim()||refs.length>50} onClick={save}>保存新版本 · 引用 {refs.length}/50</Button>
          {latest&&<Button disabled={busy||!!text} onClick={()=>{edit(latest.body);choose(latest.citations.filter(k=>live.has(k)));}}>从最新版续写</Button>}
          <span role="status">{message}</span></div>
      </>}
      {edition.notes.map(n=><details key={n.version} open={n===latest}>
        <summary>v{n.version} · {stamp(n.saved_at)} · 信源包 v{n.pack_version}</summary>
        <p style={{whiteSpace:"pre-wrap"}}>{n.body}</p>
        {n.citations.map(k=>{const r=live.get(k);return <p key={k}>{r?<a className="ti-link" href={r.url} target="_blank" rel="noreferrer">{r.title} ↗</a>:"引用已修订、撤回或移出本包"}</p>;})}
      </details>)}
    </section>}
  </Card>;
}

import {useEffect,useState} from "react";
import {Button,Input,request,stamp} from "./ui";

export type Staged={id:string;name:string};
type Sample={title:string;url:string;published:string;stars?:number;language?:string;version?:number};
type Explanation={remote:string[];local:string[];derived:string[];unsupported:string[]};
type Trial=Explanation&{receipt?:string;count:number;matched:number;total:number|null;samples:Sample[];partial:boolean;incomplete:boolean};
const choices=[["Q02","arXiv 论文"],["Q04","GitHub 项目"],["D17","指定仓库提交"]];
const fields:Record<string,string[][]>={
  Q02:[["cat","学科代码","cs.AI"],["ti","标题包含","agent"],["au","作者","Smith"],["all","关键词","reasoning"],["id","论文 ID（单独查）","2503.00258"]],
  Q04:[["org","组织","huggingface"],["keyword","关键词","transformer"],["language","语言","Python"],["stars","Stars 至少","500"],["topic","主题标签","llm"],["pushed","最近推送不早于",""]],
  D17:[["repo","组织 / 仓库","huggingface/transformers"]]
};
const utc=(days:number)=>new Date(Date.now()-days*86400000).toISOString().slice(0,10);
export function QueryForm({token,stage}:{token:string;stage:(value:Staged)=>void}){
  const [op,choose]=useState("Q02"),[values,set]=useState<Record<string,string>>({});
  const [from,start]=useState(utc(30)),[through,end]=useState(""),[hours,pace]=useState(24),[share,opt]=useState(false);
  const [busy,lock]=useState(false),[error,fail]=useState(""),[preview,show]=useState<{job:string;trial:Trial}>(),[details,explain]=useState<Explanation>();
  function reset(){show(undefined);fail("");explain(undefined);}
  const rows=[...fields[op],["title","本地标题包含",""],["omit","本地标题排除",""]];
  const children=rows.filter(([k])=>values[k]?.trim()).map(([k])=>k==="omit"?{op:"NOT",children:[{field:"title",value:values[k],op:"contains"}]}:
    {field:k,value:values[k],op:["stars","pushed"].includes(k)?"gte":["org","language","topic","cat","id","repo"].includes(k)?"eq":"contains"});
  const spec={operation:op,from,through:through||undefined,hours,share,where:{op:"AND",children}};
  async function run(){
    lock(true);reset();
    try{
      const info=await request<Explanation>(token,"/collections/explain","POST",spec);
      explain(info);
      if(info.unsupported.length)return;
      const {id}=await request<Staged>(token,"/investigations","POST",{kind:"collection",spec});
      for(let n=0;n<60;n++){
        await new Promise(resolve=>setTimeout(resolve,1200));
        const r=await request<{state:string;result:Trial}>(token,"/investigations/"+id);
        if(r.state==="completed"){show({job:id,trial:r.result});return;}
        if(["failed","cancelled"].includes(r.state))throw new Error("未能读取来源，请稍后重新试采");
      }
      fail("等待超时，未启用持续采集");
    }catch(e){fail((e as Error).message);}
    finally{lock(false);}
  }
  const t=preview?.trial;
  return <section className="th-hint th-stack">
    <fieldset className="th-stack" disabled={busy} onChange={reset}>
      <div className="th-row">{choices.map(([code,label])=><button key={code} type="button" className="ti-chip" aria-pressed={op===code} onClick={()=>{reset();choose(code);set({});}}>{label}</button>)}</div>
      <div className="bp-fields">{rows.map(([k,label,hint])=><label key={k}>{label}<Input type={k==="stars"?"number":k==="pushed"?"date":"text"} placeholder={hint} value={values[k]??""} onChange={e=>set({...values,[k]:e.target.value})}/></label>)}</div>
      <div className="bp-fields">
        <label>{op==="Q02"?"论文提交":op==="Q04"?"项目创建":"代码提交"}起日<Input type="date" max={utc(0)} value={from} onChange={e=>start(e.target.value)}/></label>
        <label>截至（留空持续更新）<Input type="date" min={from} max={utc(0)} value={through} onChange={e=>end(e.target.value)}/></label>
        <label>{through?"复查":"检查"}频率<select value={hours} onChange={e=>pace(+e.target.value)}>{[1,6,12,24,72,168].map(n=><option value={n} key={n}>每 {n} 小时</option>)}</select></label>
      </div>
      <label><input type="checkbox" checked={share} onChange={e=>opt(e.target.checked)}/> 允许相同公开请求复用采集结果，个人备注与信源包保持私有</label>
    </fieldset>
    <div><Button disabled={!from||!children.length||busy} onClick={run}>{busy?"正在试采…":"核对条件并试采"}</Button></div>
    {error&&<p role="alert">{error}</p>}
    {details&&<div>{(["remote","local","derived","unsupported"] as const).map((k,i)=><p key={k}>{["原站检索","本地筛选","证据研判","无法执行"][i]} · {details[k].join("，")||"无"}</p>)}</div>}
    {t&&preview&&<>
      <strong>{t.partial?"部分预览":"预览"} · 检查 {t.count} 条，符合 {t.matched} 条{t.total!==null?"，原站报告 "+t.total+" 条":""}</strong>
      {t.samples.map(s=><a key={s.url} className="ti-link" href={s.url} target="_blank" rel="noreferrer">{s.title} {s.stars!=null?"★ "+s.stars:s.version?"v"+s.version:""} · {s.published.slice(0,10)} ↗</a>)}
      {op==="Q04"&&<p>只跟踪检索结果。跟踪代码提交需另选「指定仓库提交」并核验。</p>}
      {t.receipt?<Button variant="primary" onClick={()=>stage({id:preview.job,name:choices.find(a=>a[0]===op)![1]+" · "+[...t.remote,...t.local].join(" / ")+" · 每 "+hours+" 小时"})}>已核验，加入草稿</Button>:<p>样本不足或接口返回不完整，请调整条件。</p>}
    </>}
  </section>;
}

type Run={phase:string;window_start:string;window_end:string;state:string;reason:string;page:number;found:number;added:number;revised:number};
type Plan={versions:{native_id:string;url:string;title:string;recorded_at:string;first_seen:string;revision:number;version?:number;stars?:string}[]|null;id:string;name:string;spec:{hours:number};packs:string[]|null;last_ok:string|null;next_run:string|null;published:string|null;paused:boolean;runs:Run[]|null};
const labels:Record<string,string>={ok:"成功",empty:"零命中",split:"分窗",paused:"暂停",failed:"失败",increment:"增量",history:"历史回溯",revision:"复查"};
export function CollectionStatus({token}:{token:string}){
  const [items,set]=useState<Plan[]>([]),[error,fail]=useState("");
  useEffect(()=>{request<{items:Plan[]}>(token,"/collections").then(r=>set(r.items)).catch(()=>fail("暂时无法读取采集计划"));},[token]);
  return <>{error}{items.map(p=><details key={p.id} className="ti-card ti-card--pad">
    <summary>{p.name} · {p.paused?"已暂停":p.runs?.length?labels[p.runs[0].state]:"待采集"}</summary>
    <p>分发到 {p.packs?.join("、")||"无"} · 每 {p.spec.hours} 小时检查</p>
    <p>最近发文 {p.published?stamp(p.published):"—"} · 最近成功 {p.last_ok?stamp(p.last_ok):"—"} · 下次检查 {!p.paused&&p.next_run?stamp(p.next_run):"—"}</p>
    {p.runs?.map((r,i)=><p key={i}>{labels[r.phase]} · {r.window_start.slice(0,10)} 至 {r.window_end.slice(0,10)} · 第 {r.page} 页 · {labels[r.state]} · 读取 {r.found} / 新增 {r.added} / 修订 {r.revised} {r.reason}</p>)}
    {p.versions?.map(v=><p key={v.native_id+"-"+v.revision}><a href={v.url} target="_blank" rel="noreferrer">{v.title} ↗</a> · {v.version?"v"+v.version:v.stars?"★ "+v.stars:""} · 第 {v.revision} 版 · 首见 {stamp(v.first_seen)} · 记录 {stamp(v.recorded_at)}</p>)}
  </details>)}</>;
}

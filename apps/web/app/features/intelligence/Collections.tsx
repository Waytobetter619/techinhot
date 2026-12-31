import {useEffect,useState} from "react";
import {Button,Input,request,stamp} from "./ui";


type Sample={title:string;url:string;published:string;stars?:number;language?:string;version?:number};
type Explanation={remote:string[];local:string[];derived:string[];unsupported:string[]};
type Trial={covered:boolean;coverage?:{start?:string;through?:string};examined:number;matched:number;samples:{url:string;title:string}[];truncated:boolean;request?:{id:string;state:string}};
const choices=[["Q02","arXiv 论文"],["Q04","GitHub 项目"],["D17","指定仓库提交"]];
const fields:Record<string,string[][]>={
  Q02:[["cat","学科代码","cs.AI"],["ti","标题包含","agent"],["au","作者","Smith"],["all","关键词","reasoning"],["id","论文 ID（单独查）","2503.00258"]],
  Q04:[["org","组织","huggingface"],["keyword","关键词","transformer"],["language","语言","Python"],["stars","Stars 至少","500"],["topic","主题标签","llm"],["pushed","最近推送不早于",""]],
  D17:[["repo","组织 / 仓库","huggingface/transformers"]]
};
const utc=(days:number)=>new Date(Date.now()-days*86400000).toISOString().slice(0,10);
export function QueryForm({token,pending}:{token:string;pending:(id:string)=>void}){
  const [op,choose]=useState("Q02"),[values,set]=useState<Record<string,string>>({});
  const [from,start]=useState(utc(30)),[through,end]=useState("");
  const [busy,lock]=useState(false),[error,fail]=useState(""),[preview,show]=useState<Trial>(),[details,explain]=useState<Explanation>();
  function reset(){show(undefined);fail("");explain(undefined);}
  const [caps,limit]=useState<Record<string,string[]>>(),[phrase,ask]=useState(""),[job,queue]=useState("");
  useEffect(()=>{void request<Record<string,string[]>>(token,"/collections/fields").then(limit).catch(()=>fail("字段权限暂不可用"));},[token]);
  const rows=[...fields[op],["title","本地标题包含",""],["omit","本地标题排除",""],["excerpt","摘要包含",""]]
    .filter(([k])=>!caps?.[op]||caps[op].includes(k==="omit"?"title":k));
  async function assist(){
    reset();lock(true);
    try{queue((await request<{id:string}>(token,"/investigations","POST",{kind:"queryFields",operation:op,query:phrase})).id);}
    catch(e){fail((e as Error).message);lock(false);}
  }
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,attempt=0;
    async function poll(){
      try{
        const answer=await request<{state:string;result?:{error?:string;fields:{field:string;value:string}[];from:string;through:string}}>(token,"/investigations/"+job);
        if(!active)return;
        if(["created","active","retry"].includes(answer.state)&&++attempt<80){timer=setTimeout(poll,1500);return;}
        const result=answer.result;
        if(!result||result.error)throw new Error(result?.error||"未能解析条件，请手动填写");
        if(result.fields.some(f=>!rows.some(([k])=>f.field===k)))throw new Error("当前工具无法填写部分字段");
        set(Object.fromEntries(result.fields.map(f=>[f.field,f.value])));
        if(result.from)start(result.from);end(result.through);
      }catch(e){if(active)fail((e as Error).message);}
      if(active){queue("");lock(false);}
    }
    void poll();return ()=>{active=false;clearTimeout(timer);};
  },[job,token]);
  const children=rows.filter(([k])=>values[k]?.trim()).map(([k])=>k==="omit"?{op:"NOT",children:[{field:"title",value:values[k],op:"contains"}]}:
    {field:k,value:values[k],op:["stars","pushed"].includes(k)?"gte":["org","language","topic","cat","id","repo"].includes(k)?"eq":"contains"});
  const spec={operation:op,from,through:through||undefined,where:{op:"AND",children}};
  async function run(submit=false){
    lock(true);reset();
    try{
      const info=await request<Explanation>(token,"/collections/explain","POST",spec);
      explain(info);
      if(info.unsupported.length)return;
      show(await request<Trial>(token,"/collections/local","POST",{spec,submit}));
    }catch(e){fail((e as Error).message);}
    finally{lock(false);}
  }
  const t=preview;
  return <section className="th-hint th-stack">
    <fieldset className="th-stack" disabled={busy} onChange={reset}>
      <div className="th-row">{choices.map(([code,label])=><button key={code} type="button" className="ti-chip" aria-pressed={op===code} onClick={()=>{reset();choose(code);set({});}}>{label}</button>)}</div>
      <div className="th-row"><Input aria-label="自然语言检索条件" placeholder="描述检索要求，自动填入下方字段" maxLength={300} value={phrase} onChange={e=>ask(e.target.value)}/>
        <Button onClick={assist} disabled={busy||phrase.trim().length<2||!rows.length}>AI 快捷填写</Button></div>
      {!rows.length&&<p>此渠道暂无可用字段</p>}
      <div className="bp-fields">{rows.map(([k,label,hint])=><label key={k}>{label}<Input type={k==="stars"?"number":k==="pushed"?"date":"text"} placeholder={hint} value={values[k]??""} onChange={e=>set({...values,[k]:e.target.value})}/></label>)}</div>
      <div className="bp-fields">
        <label>{op==="Q02"?"论文提交":op==="Q04"?"项目创建":"代码提交"}起日<Input type="date" max={utc(0)} value={from} onChange={e=>start(e.target.value)}/></label>
        <label>截至（留空持续更新）<Input type="date" min={from} max={utc(0)} value={through} onChange={e=>end(e.target.value)}/></label>
      </div>
    </fieldset>
    <div><Button disabled={!from||!children.length||busy} onClick={()=>run()}>{busy?"正在检索…":"检索本地数据"}</Button></div>
    {error&&<p role="alert">{error}</p>}
    {details&&<div>{(["remote","local","derived","unsupported"] as const).map((k,i)=><p key={k}>{["原站检索","本地筛选","证据研判","无法执行"][i]} · {details[k].join("，")||"无"}</p>)}</div>}
    {t&&<>
      <strong>{t.examined?"本地检索 "+t.examined+" 条，命中 "+t.matched+" 条":"本地暂无该渠道的结构化记录"}</strong>
      <p>{t.covered?"已覆盖指定范围":t.coverage?.start?"仅部分覆盖 · 可查窗口 "+t.coverage.start.slice(0,10)+" 至 "+t.coverage.through?.slice(0,10):"尚无完整覆盖记录"}</p>
      {t.truncated&&<p>本次仅核对最近更新的 1,000 条数据。</p>}
      {t.samples.map(r=><a className="ti-link" key={r.url} href={r.url} rel="noreferrer" target="_blank">{r.title} ↗</a>)}
      {t.request?<><p role="status">{t.request.state==="pending"?"需求已提交，等待核验":"已有处理记录"}</p>{t.request.state==="pending"&&<Button onClick={()=>pending(t.request!.id)}>处理后加入此包</Button>}</>:
        <Button disabled={busy} onClick={()=>run(true)}>{t.covered?"复用已有检索条件":"提交补充采集需求"}</Button>}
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

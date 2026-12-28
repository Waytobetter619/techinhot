import {useEffect,useState} from "react";
import {Button,Card,Input,request,stamp} from "./ui";

type Idea={id:string;source_id:string|null;name:string;topic:string;reason:string;assisted:boolean;
  search_term:string;decision:"pending"|"approved"|"rejected";verified_url:string|null;reviewed_at:string|null};
type Topic={id:string;name:string;next_run:string|null};
type Props={token:string;editor:boolean;search:(q:string)=>void};

export function Reviews({token,editor,search,trial,follow,following}:Props & {
  trial:(url:string,id:string)=>void;follow:(id:string)=>void;following:Set<string>}) {
  const [data,set]=useState<{candidates:Idea[];topics:Topic[];packTerms?:string[]}>();
  const [filter,select]=useState<Idea["decision"]>("pending");
  const [busy,lock]=useState(false),[error,fail]=useState("");
  const [version,refresh]=useState(0);
  useEffect(()=>{
    let live=true;
    request<{candidates:Idea[];topics:Topic[];packTerms?:string[]}>(token,"/discovery").then(r=>{if(live)set(r);})
      .catch(e=>{if(live)fail(e.message);});
    return ()=>{live=false;};
  },[version,token]);
  async function submit(path:string,body:unknown,next?:Idea["decision"]){
    lock(true);fail("");
    try{
      await request(token,path,"POST",body);
      if(next)select(next);
      refresh(n=>n+1);
    }catch(e){fail((e as Error).message);}
    finally{lock(false);}
  }
  const items=data?.candidates.filter(c=>c.decision===filter);
  return <>
    {error&&<p role="alert">{error}</p>}
    <Card title="候选信源">
      <p className="ti-muted">核验后，选择关注或试采。</p>
      <div className="th-row">{(["pending","approved","rejected"] as const).map(k=>
        <button key={k} className="ti-chip" aria-pressed={filter===k} onClick={()=>select(k)}>
          {({pending:"待核验",approved:"已核验",rejected:"已搁置"})[k]} · {data?.candidates.filter(c=>c.decision===k).length??0}
        </button>)}</div>
      {!data?<p>读取中…</p>:!items?.length?<p className="ti-muted">暂无此类线索。可在下方开启主题发现，或在信源池按关键词发现。</p>:
        items.map(c=>{
          const path="/candidates/"+c.id+"/review";
          return <div key={c.id} className="th-entry th-stack">
            <div className="th-row"><span className="ti-tag ti-tag--brand">{c.assisted?"AI 推荐":"本地匹配"}</span>
              <h3>{c.name}</h3><small>{c.source_id?"公共池":"外部机构"} · {c.topic}</small></div>
            <p>{c.reason}</p>
            <div className="th-row"><Button variant="text" onClick={()=>search(c.source_id?c.name:c.search_term)}>
              {c.source_id?"查看公共池信息":"核对检索词 · "+c.search_term}</Button>
              {c.reviewed_at&&<small>核验记录 · {stamp(c.reviewed_at)}</small>}</div>
            {editor&&(c.decision==="approved"? c.source_id?
              <Button disabled={following.has(c.source_id)||busy} onClick={()=>follow(c.source_id!)}>{following.has(c.source_id)?"已关注":"确认关注"}</Button>:
              <><p>{c.verified_url}</p><Button onClick={()=>trial(c.verified_url!,c.id)}>进入试采</Button></>:
              <form onSubmit={e=>{
                e.preventDefault();
                const target=c.source_id?{sourceId:c.source_id}:{url:new FormData(e.currentTarget).get("address")};
                void submit(path,{decision:"approved",confirmed:true,...target},"approved");
              }}>
                {!c.source_id&&<label>人工核对的官方网址<Input name="address" type="url" required pattern="https://.+" maxLength={2048} placeholder="https://…"/></label>}
                <label><input required type="checkbox"/> 我已核对发布方、来源与使用范围</label>
                <div className="th-row"><Button variant="primary" type="submit" disabled={busy}>通过核验</Button>
                  {filter==="pending"&&<Button disabled={busy} onClick={()=>void submit(path,{decision:"rejected"})}>搁置</Button>}</div>
              </form>)}
          </div>;
        })}
    </Card>
    {editor&&<Card title="每日主动发现">
      <p className="ti-muted">选择已关注主题，每天推荐一次。会向已配置的模型提交主题，可能消耗团队额度。不会访问候选网站或启用元宝搜索。</p>
      {data&&!data.packTerms?.length&&!data.topics.length&&<p>请先在信源池关注一个主题。</p>}
      {!!data?.packTerms?.length&&<details><summary>从信源包选词并独立关注</summary><div className="th-row">
        {data.packTerms.map(term=><Button disabled={busy} key={term} onClick={()=>void submit("/discovery/from-pack",{term})}>关注并每日发现 · {term}</Button>)}
      </div></details>}
      {data?.topics.map(t=><div key={t.id} className="th-row">
        <strong className="th-grow">{t.name}</strong>{t.next_run&&<small>下次排队 · {stamp(t.next_run)}</small>}
        <Button disabled={busy} onClick={()=>void submit("/watches/"+t.id+"/discovery",{enabled:!t.next_run})}>{t.next_run?"停止发现":"开启每日发现"}</Button>
      </div>)}
    </Card>}
  </>;
}

type Row={found?:number;created?:number;urls?:number;extracted?:number;visible?:number;latest_url?:string;latest_title?:string;last_hit?:string;packs?:string[];primary_ok?:string;id:string;name:string;kind:string;alert:string|null;last_ok:string|null;week:number;previous:number;described:number;
  publishers:number;failed:number;attempts:number;fetched:number|null;matched:number|null;changed:number|null};
type Coverage={tag:string;active:number;total:number;articles:number;subscribed:number};
export function Quality({token,search}:Pick<Props,"token"|"search">){
  const [report,set]=useState<{rows:Row[];coverage:Coverage[]}>();
  const [error,fail]=useState(""),[only,toggle]=useState(false),[query,find]=useState("");
  useEffect(()=>{
    let live=true;
    request<{rows:Row[];coverage:Coverage[]}>(token,"/source-report").then(r=>{if(live)set(r);})
      .catch(e=>{if(live)fail(e.message);});
    return ()=>{live=false;};
  },[token]);
  if(!report)return <p role="status">{error||"读取采集记录…"}</p>;
  const {rows,coverage}=report,alerts=rows.filter(r=>r.alert);
  const sources=rows.filter(r=>r.kind!=="topic");
  const attempts=sources.reduce((s,r)=>s+r.attempts,0),failed=sources.reduce((s,r)=>s+r.failed,0);
  return <>
    <div className="th-row"><h1 className="th-grow">采集质量</h1><span className="ti-muted">滚动 7 天 · 对比前 7 天</span></div>
    <div className="th-grid">{[["监测项",rows.length],["采集成功率",attempts?Math.round(100*(1-failed/attempts))+"%":"暂无记录"],["需要关注",alerts.length]].map(([label,n])=>
      <section key={label} className="ti-card ti-card--pad th-stack"><span className="ti-muted">{label}</span><h1 className="ti-num">{n}</h1></section>)}</div>
    <Card title="异常与主题缺口">
      <div className="th-row"><button className="ti-chip" aria-pressed={only} onClick={()=>toggle(!only)}>只看异常 · {alerts.length}</button>
        <small>按来源统计检查次数，包内命中另计。</small></div>
      {!(only?alerts:rows).length&&<p>{only?"暂无异常":"暂无来源。可先配置信源包。"}</p>}
      {(only?alerts:rows).map(r=><div className="th-entry th-stack" key={r.id}>
        <div className="th-row"><h3 className="th-grow">{r.name}</h3>
          {r.primary_ok==="false"&&<span className="ti-tag">备用索引 · 原站待恢复</span>}{r.alert&&<strong className="th-hint">{r.alert}</strong>}
          {(r.kind==="topic"||r.alert)&&<Button variant="text" onClick={()=>search(r.name)}>查找补充来源</Button>}</div>
        <p>本周 {r.week} 条 · 前周 {r.previous} 条 · 含摘要 {r.described} 条{r.kind==="topic"?" · "+r.publishers+" 个来源":""}</p>
        {r.kind==="source"&&<details><summary>采集与入库</summary>
          <p>抓取条次 {r.found??"—"} · 首次入库 {r.created??"—"}</p>
          <p>近 7 天按收录时间去重 {r.urls} 篇 · 已提取正文 {r.extracted} · 可见 {r.visible} · 命中 {r.week}</p>
          {r.latest_url&&<a href={r.latest_url} className="ti-link" target="_blank" rel="noreferrer">{r.latest_title} ↗</a>}
        </details>}
        {!!r.packs?.length&&<small>{r.packs.join(" / ")}</small>}{r.kind!=="topic"&&<small>最近命中 · {r.last_hit?stamp(r.last_hit):"近两周无"}　上次成功 · {stamp(r.last_ok)}　检查 {r.attempts} 次 · 失败 {r.failed} 次
          {r.fetched!=null&&" · 读取 "+r.fetched+" 条次 · 命中 "+r.matched+" 条次 · 新增或修订 "+r.changed+" 条"}</small>}
      </div>)}
    </Card>
    <Card title="公共池覆盖 · 产业与主题">
      <Input aria-label="筛选覆盖标签" placeholder="输入产业或主题" value={query} onChange={e=>find(e.target.value)}/>
      <small>按信源标签统计，近 7 天有公开内容视为活跃。含包内来源与直接订阅。</small>
      {!coverage.length&&<p>暂无已标注的公共信源。</p>}
      {coverage.filter(c=>c.tag.toLowerCase().includes(query.toLowerCase())).map(c=>
        <div className="th-row" key={c.tag}><Button variant="text" onClick={()=>search(c.tag)}>{c.tag}</Button>
          <progress className="th-grow" max={c.total} value={c.active} aria-label={c.tag+"活跃度"}/>
          <small>活跃 {c.active}/{c.total} · 已关注 {c.subscribed} · {c.articles} 条</small></div>)}
    </Card>
  </>;
}

import {useEffect,useState} from "react";
import {organize} from "./evidence";
import {Button,Card,Icon,Tags,request,stamp} from "./ui";
export type Watch={id:string;name:string;kind:"topic"|"source"|"address";source_id:string|null;last_ok:string|null;next_run:string|null;failures:number;terms:string[]|null;exclusions:string[]|null;version:number;body:string|null};
type Hit={watch:string;url:string;title:string;published:string|null;observed:string;source:string;channel:string;name:string;revision:number;excerpt:string;tags:string[]};
type History={notes:{version:number;body:string;saved_at:string}[];corrections:{revision:number;url:string;title:string;prior_title:string;excerpt:string;prior_excerpt:string;observed_at:string}[]};
type Props={token:string;wiki:boolean;watches:Watch[];editor:boolean;discover:()=>void;refresh:()=>void};

function unique(rows:Hit[]){
  const entries=new Map<string,Hit & {reasons:Set<string>}>();
  for(const row of rows){
    const prev=entries.get(row.url);
    if(prev)prev.reasons.add(row.name);
    else entries.set(row.url,{...row,reasons:new Set([row.name])});
  }
  return [...entries.values()];
}

export function Journal({token,wiki,watches,editor,discover,refresh}:Props) {
  const [selected,select]=useState(wiki ? watches[0]?.id??"" : "");
  const [items,setItems]=useState<Hit[]>([]),[history,setHistory]=useState<History>();
  const [more,setMore]=useState(false),[busy,setBusy]=useState(true),[message,setMessage]=useState("");
  const [offset,setOffset]=useState(0),[sequence,reload]=useState(0);
  const current=watches.find(w=>w.id===selected);
  const [draft,setDraft]=useState("");
  useEffect(()=>{setDraft(current?.body??"");},[current?.id,current?.version,current?.body]);
  useEffect(()=>{
    let active=true;
    setBusy(true);setMessage("");
    const params=new URLSearchParams({offset:String(offset)});
    if(selected)params.set("watch",selected);
    void Promise.all([request<{items:Hit[];more:boolean}>(token,"/stream?"+params),
      wiki && selected ? request<History>(token,"/watches/"+selected+"/history") : undefined])
      .then(([r,h])=>{if(active){setItems(prev=>offset?[...prev,...r.items]:r.items);setMore(r.more);setHistory(h);}})
      .catch(e=>{if(active)setMessage(e.message);})
      .finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[selected,offset,sequence,token,wiki]);
  function choose(id:string){
    if(wiki && id!==selected && draft!==(current?.body??"") && !window.confirm("离开将放弃尚未保存的笔记，继续吗？"))return;
    select(id);setOffset(0);setItems([]);setHistory(undefined);reload(s=>s+1);}
  const cards=unique(items);
  const topics=wiki?organize(cards):[];
  const sources=new Set(cards.map(c=>c.source));
  const domains=new Set(cards.map(c=>URL.parse(c.url)?.hostname.replace(/^www\./,"")).filter(Boolean));
  const labels=new Set(cards.flatMap(c=>c.tags));
  async function save(){
    if(!current)return;
    setBusy(true);
    try{
      await request(token,"/watches/"+current.id+"/notes","POST",{version:current.version,body:draft});
      refresh();reload(s=>s+1);
    }catch(e){setMessage((e as Error).message);setBusy(false);}
  }
  return <div className="th-stack">
    <div className="th-row"><h1 className="th-grow">{wiki?"情报 Wiki":"情报动态"}</h1>
      <Button icon="refresh" disabled={busy} onClick={()=>{choose(selected);refresh();}}>刷新</Button>
      <Button icon="plus" variant="primary" onClick={discover}>发现信源</Button></div>
    {message && <p className="th-hint" role="alert">{message}</p>}
    {!watches.length ? <section className="ti-card th-empty"><span className="th-emblem"><Icon name="network"/></span>
      <h2>{editor?"从一个值得追踪的问题开始":"查看团队的研究成果"}</h2><p>{editor?"关注一个产业、主题或网址。新证据会归到相应专题，保留原始出处。":"当前为只读成员，可以浏览公共信源池和团队报告。"}</p>
      <Button onClick={discover} variant="primary" icon="layers">浏览信源池</Button></section> :
    <div className="th-columns"><div className="th-stack">
      {wiki && current && <>
        <Card title={current.name+" · 专题摘要"}>
          <div className="th-row"><Tags values={[...labels].slice(0,10)}/></div>
          {cards.length>0 ? <>
            <p>已读入 {cards.length} 个原文链接，涉及 {sources.size} 个来源、{domains.size} 个域名。{domains.size<2?"还缺少其他出处交叉核对。":"多域名可能转载同一原文，仍需核对首发出处。"}</p>
            <p><b>最近变化</b>　{cards[0].title} <a className="ti-link" href="#ref-1">[1]</a></p>
            {cards.length>1 && <p><b>此前记录</b>　{cards[1].title} <a className="ti-link" href="#ref-2">[2]</a></p>}
          </>:<p>还没有匹配的公开记录或采集结果。</p>}
          {history?.corrections.map((c,i)=><details key={i}><summary>原文有更新 · v{c.revision} · {stamp(c.observed_at)}</summary>
            <p>原记录 · {c.prior_title}　{c.prior_excerpt}</p><p>更新后 · {c.title}　{c.excerpt}</p></details>)}
        </Card>
        {topics.length>0 && <Card title="证据与待核实问题">
          <p className="ti-muted">按原文关键词整理。每条摘录保留出处，出现关键词不能证明事件已发生。</p>
          {topics.map(t=><details key={t.stage} open={t.review||undefined}>
            <summary>{t.stage} · {t.claims.length} 条 · {t.domains} 个域名 {t.review?" · 有待复核的表述":""}</summary>
            {t.claims.map(c=><p key={c.ref}><a className="ti-link" href={"#ref-"+c.ref}>[{c.ref}]</a> {c.qualifier} · {c.quote}</p>)}
            <p className="th-hint">{t.gap}</p>
          </details>)}
        </Card>}
        <Card title={"我的研判 · v"+current.version}>
          <textarea className="ti-textarea" aria-label="研判笔记" value={draft} maxLength={8000} rows={5} readOnly={!editor} onChange={e=>setDraft(e.target.value)} placeholder="记录判断、反证和下一步要验证的问题。在下方选择引用，保留证据链接。"/>
          {editor && <Button variant="primary" disabled={busy||!draft.trim()||draft===current.body} onClick={save}>保存新版本</Button>}
          {history?.notes.map(n=><details key={n.version}><summary>v{n.version} · {stamp(n.saved_at)}</summary><p className="whitespace-pre-wrap">{n.body}</p></details>)}
        </Card></>}
      <section className="ti-card"><header className="ti-card__header"><h2>{wiki?"证据时间线":current?.name||"全部关注"}</h2>
        <span className="ti-card__extra ti-muted">已加载 {cards.length} 条</span></header>
        {!cards.length && <p className="th-entry">{busy?"读取中…":"目前没有命中内容，请检查关注条件与更新状态。"}</p>}
        {cards.map((c,i)=><article id={"ref-"+(i+1)} key={c.url} className="th-entry">
          <div className="th-row ti-muted">{wiki && <b className="ti-num">[{i+1}]</b>}{c.source} · {stamp(c.published||c.observed)}{!c.published?" 观察":""}
          {c.revision>1 && <span className="ti-tag ti-tag--brand">已更新 v{c.revision}</span>}</div>
          <h3><a href={c.url} target="_blank" rel="noreferrer">{c.title} <Icon name="arrow-up-right"/></a></h3>
          <p>{c.excerpt}</p><div className="th-row"><Tags values={[...c.reasons]}/>
          {wiki && watches.filter(w=>w.id!==selected && w.kind==="topic" &&
            [c.title,c.excerpt,...c.tags].join(" ").toLowerCase().includes(w.name.toLowerCase())).map(w=>
            <Button variant="ghost" key={w.id} icon="link" onClick={()=>choose(w.id)}>关联 · {w.name}</Button>)}
          {wiki && editor && <Button variant="text" onClick={()=>{setDraft(d=>(d+"\n"+c.title+" · "+c.url+" · v"+c.revision).trim());setMessage("引用已插入研判笔记，请保存新版本。");}}>引用到笔记</Button>}</div>
        </article>)}
        {more && <div className="th-entry"><Button disabled={busy} onClick={()=>setOffset(offset+50)}>加载更早的记录</Button></div>}
      </section></div>
      <aside className="th-stack"><Card title={wiki?"专题目录":"按关注筛选"}>
        {!wiki && <button className="th-pick" aria-pressed={!selected} onClick={()=>choose("")}>全部关注</button>}
        {watches.map(w=><button className="th-pick" aria-pressed={selected===w.id} key={w.id} onClick={()=>choose(w.id)}><Icon name={w.kind==="topic"?"bookmark":"link"}/>{w.name}</button>)}</Card>
        <Card title="证据概览"><div className="th-metrics">{[[cards.length,"原文"],[sources.size,"来源"],[domains.size,"域名"]].map(([n,label])=><div key={label}><b className="ti-num">{n}</b>{label}</div>)}</div>
          <p className="ti-muted">按已加载记录统计，同一链接合并展示。{more?"还有更早记录。":""}</p></Card></aside>
    </div>}
  </div>;
}

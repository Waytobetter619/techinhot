import {HotTopics} from "../feed/HotTopics";
import type {HotResponse,HotStripEntry} from "@aihot/contracts/site";
import {useEffect,useState,type CSSProperties,type ReactNode} from "react";
import {Link,useLocation,useNavigate,useRevalidator} from "react-router";
import {inNav} from "../../components/shell/nav";
import {useTeam} from "./session";
import type {Watch} from "./Journal";
import {Button,Icon,request} from "./ui";

type Hit={level?:string;watch:string;url:string;title:string;published:string|null;observed:string;source:string;channel:string;name:string;revision:number;excerpt:string;tags:string[]};
type MiniEntity={name:string;entity_key:string;kind:string;documents:number};
type MiniEvent={record_key:string;event_key:string;actor:string|null;stage:string;category:string;status:string;url:string;published_at:string|null};
type MiniLedger={summary:{entities:number;events:number;documents:number};entities:MiniEntity[];events:MiniEvent[]};
type Props={hotEntries?:HotStripEntry[]|null;token?:string;watches?:Watch[];packs?:{id:string;name:string}[];onRefreshAll?:()=>void;children?:ReactNode};
type Pulse={leads?:number;week:number;sources:number;hours:number[];topics:[string,number][];ranking:[string,number][];
  latest:{title:string;url:string;observed:string;volume?:number;source?:string;repo?:string;kind?:string;updates?:{title:string;url:string;kind:string;observed:string}[]}[]};

const HOUR=3600000,DAY=24*HOUR;
const windows=[["all","全部"],["24h","24H"],["7d","7D"]] as const;
const when=(c:Hit)=>new Date(c.observed).getTime();
const pad=(n:number)=>String(n).padStart(2,"0");

function dayLabel(ts:number){
  const d=new Date(ts),today=new Date();today.setHours(0,0,0,0);
  const diff=Math.round((today.getTime()-new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime())/DAY);
  return diff<=0?"TODAY · 今天":diff===1?"YESTERDAY · 昨天":`${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}
const clock=(ts:number)=>{const d=new Date(ts);return `${pad(d.getHours())}:${pad(d.getMinutes())}`;};
const liveClock=(d:Date)=>`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function dedupe(rows:Hit[]){
  const map=new Map<string,Hit>();
  for(const r of rows) if(!map.has(r.url)) map.set(r.url,r);
  return [...map.values()];
}
function RadarGlyph({active}:{active:boolean}){
  return <svg className={"th-radar-svg"+(active?" is-live":"")} viewBox="0 0 44 44" aria-hidden="true">
    <circle cx="22" cy="22" r="20" className="th-radar-ring"/>
    <circle cx="22" cy="22" r="13" className="th-radar-ring"/>
    <circle cx="22" cy="22" r="6" className="th-radar-ring"/>
    <line x1="22" y1="2" x2="22" y2="42" className="th-radar-axis"/>
    <line x1="2" y1="22" x2="42" y2="22" className="th-radar-axis"/>
    <g className="th-radar-sweep">
      <path d="M22,22 L22,2 A20,20 0 0,1 39.3,12 Z" fill="url(#th-sweep-grad)"/>
      <line x1="22" y1="22" x2="22" y2="2" stroke="currentColor" strokeWidth="1.6"/>
    </g>
    <circle cx="22" cy="22" r="2.6" fill="currentColor"/>
    <circle cx="31" cy="14" r="2" className="th-radar-blip"/>
    <defs>
      <linearGradient id="th-sweep-grad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="currentColor" stopOpacity="0.45"/>
        <stop offset="100%" stopColor="currentColor" stopOpacity="0"/>
      </linearGradient>
    </defs>
  </svg>;
}

function Spectrum({values}:{values:number[]}){
  const max=Math.max(1,...values);
  return <svg className="th-spectrum" viewBox={`0 0 ${values.length*7} 32`} preserveAspectRatio="none" aria-hidden="true">
    {values.map((v,i)=>{
      const h=Math.max(2.5,(v/max)*30);
      return <rect key={i} x={i*7+1} y={32-h} width="4.5" height={h} fill={!v?"var(--th-glass-line)":v===max?"var(--th-gold)":"currentColor"}/>;
    })}
  </svg>;
}

// The ridge follows the same hourly series as the miniature histogram.
function SignalTrace({values}:{values:number[]}){
  const peak=Math.max(0,...values);
  if(!peak)return null;
  const points=values.map((_,i)=>{
    const window=values.slice(Math.max(0,i-1),i+2);
    return 58-40*window.reduce((sum,n)=>sum+n,0)/window.length/peak;
  });
  const peakIndex=values.indexOf(peak);
  function ridge(layer:number){
    const y=(i:number)=>points[i]!*(1-layer/19)+layer*3.5;
    return points.slice(1).reduce((path,_,i)=>
      path+" C"+(i*12+6)+","+y(i)+" "+(i*12+6)+","+y(i+1)+" "+(i*12+12)+","+y(i+1),"M0,"+y(0));
  }
  return <svg className="th-trace" viewBox="0 0 276 80" aria-hidden="true" preserveAspectRatio="none">
    {Array.from({length:11},(_,layer)=>
      <path key={layer} d={ridge(layer)} transform={"translate("+layer*2+" 0)"}
        fill="none" stroke="currentColor" strokeWidth={layer?0.6:1} opacity={layer ? .35-layer*.025 : .6}/>)}
    <circle cx={peakIndex*12} cy={points[peakIndex]} r="2" fill="var(--th-gold)"/>
  </svg>;
}

function Rank({rows,active,onPick}:{rows:[string,number][];active?:string;onPick?:(name:string)=>void}){
  const max=Math.max(1,...rows.map(r=>r[1]));
  return <ol className="ti-rank th-rank">{rows.map(([name,n])=>
    <li key={name} role={onPick?"button":undefined} tabIndex={onPick?0:undefined} aria-pressed={onPick?active===name:undefined}
      onClick={()=>onPick?.(name)} onKeyDown={e=>{if(onPick&&(e.key==="Enter"||e.key===" ")){e.preventDefault();onPick(name);}}}>
      <span className="ti-rank__name">{name}</span>
      <span className="ti-rank__bar"><i style={{"--v":Math.round(n/max*100)} as CSSProperties}/></span>
      <span className="ti-rank__val">{n}</span>
    </li>)}</ol>;
}

export function Overview({hotEntries,token,watches=[],packs=[],onRefreshAll,children}:Props){
  const {session}=useTeam();
  const {pathname,search}=useLocation();
  const filters=new URLSearchParams(search);
  for(const k of [...filters.keys()])if(!["category","channel","tag"].includes(k))filters.delete(k);
  const suffix=filters.size?"?"+filters.toString():"";
  const navigate=useNavigate(),revalidator=useRevalidator();
  const [watch,setWatch]=useState(()=>new URLSearchParams(search).get("pack")??"");
  const [win,setWin]=useState<"all"|"24h"|"7d">("all");
  const [items,setItems]=useState<Hit[]>([]);
  const [more,setMore]=useState(false),[offset,setOffset]=useState(0);
  const [live,setLive]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [pulse,setPulse]=useState<Pulse|null>(null),[stale,setStale]=useState(false);
  const [snapshot,setLedger]=useState<(MiniLedger & {owner:string})|null>(null);
  const ledger=snapshot?.owner===session?.token?snapshot:null;
  const [seq,setSeq]=useState(0),[tick,setTick]=useState(0);
  const [now,setNow]=useState(0);
  const personal=!!token;
  const params=watch?"?watch="+encodeURIComponent(watch):"";
  useEffect(()=>{
    if(!live)return;
    const timer=setInterval(()=>{if(!document.hidden)setTick(t=>t+1);},60000);
    return ()=>clearInterval(timer);
  },[live]);
  useEffect(()=>{
    let active=true;
    const read=token?request<Pulse>(token,"/pulse"+params):
      fetch("/api/site/pulse",{credentials:"omit"}).then(async r=>{
        if(!r.ok)throw new Error("pulse");
        return await r.json() as Pulse;
      });
    read.then(p=>{
      if(!active)return;
      if(!p?.hours)throw new Error("missing metrics");
      setNow(Date.now());setPulse(p);setStale(false);
    }).catch(()=>{if(active)setStale(true);});
    if(session)request<MiniLedger>(session.token,"/industry?scope="+(personal?"personal":"public")+(packs.some(p=>p.id===watch)?"&pack="+watch:"")+"&offset=0")
      .then(r=>{if(active)setLedger({...r,owner:session.token});}).catch(()=>{if(active)setLedger(null);});
    else setLedger(null);
    return ()=>{active=false;};
  },[session,token,personal,params,seq,tick]);
  useEffect(()=>{
    if(!token)return;
    let active=true;
    const q=new URLSearchParams({offset:String(offset),days:win==="all"?"0":win==="24h"?"1":"7"});
    if(watch)q.set("watch",watch);
    setBusy(true);setError("");
    request<{items:Hit[];more:boolean}>(token,"/stream?"+q)
      .then(r=>{if(active){setItems(prev=>offset?dedupe([...prev,...r.items]):dedupe(r.items));setMore(r.more);}})
      .catch(e=>{if(active)setError((e as Error).message);})
      .finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[token,watch,offset,seq,win]);

  function reset(){
    setOffset(0);setItems([]);setSeq(v=>v+1);
    if(!personal)void revalidator.revalidate();
    onRefreshAll?.();
  }
  const hours=pulse?.hours??Array<number>(24).fill(0);
  const count24=pulse?hours.reduce((a,b)=>a+b,0):"—";
  const sources=pulse?.ranking??[];
  const showHot=inNav("/hot");
  const [ranking,rank]=useState<HotResponse>();
  useEffect(()=>{
    if(!showHot||personal||hotEntries?.length)return;
    const ctrl=new AbortController();
    const update=()=>fetch("/api/site/hot",{signal:ctrl.signal}).then(r=>r.ok?r.json():null).then(r=>{if(r?.entries?.length>=0)rank(r);}).catch(()=>{});
    void update();
    const timer=setInterval(update,300000);
    return ()=>{clearInterval(timer);ctrl.abort();};
  },[showHot,personal,hotEntries]);
  const focused=packs.some(p=>p.id===watch);
  const hot=!focused&&session&&ledger?.entities.length?ledger.entities.slice(0,6).map(e=>[e.name,e.documents] as [string,number]):pulse?.topics??[];
  const [project,expand]=useState("");
  const tickerItems=pulse?.latest??[];
  const expanded=project?tickerItems.find(c=>c.repo===project):undefined;
  const pending=items.length&&win==="all"&&tickerItems[0]&&new Date(tickerItems[0].observed).getTime()>when(items[0]);
  const visible=items;
  let lastDay="";
  return <div className="th-stack th-overview">
    <section className="th-cmd" aria-label="态势指挥台">
      <SignalTrace values={hours}/>
      <div className="th-cmd__top">
        <div className="th-cmd__id">
          <RadarGlyph active={live}/>
          <div>
            <div className="th-cmd__eyebrow">
              <span>{stale?"更新异常":live?"上次更新":"已暂停"}</span>
              <span className="th-cmd__clock">{now?liveClock(new Date(now)):"--:--:--"}</span>
            </div>
            <h1>{personal?"个人监测":"情报"}态势</h1>
          </div>
        </div>
        <div className="th-cmd__ctrl">
          <Link to="/more" className="o-sign lg:hidden">更多</Link>
          {!session&&<Link to="/team" className="o-sign wide:hidden">登录</Link>}
          <div className="th-cmd-seg" role="group" aria-label="情报范围">
            <Link to={"/"+suffix} aria-current={pathname==="/"?"page":undefined}>AI 精选</Link>
            <Link to={"/all"+suffix} aria-current={pathname==="/all"?"page":undefined}>全部动态</Link>
            <Link to="/team?view=mine" aria-current={personal?"page":undefined}>我的关注</Link>
          </div>
          <button type="button" className="th-cmd-live" aria-label="自动更新" aria-pressed={live} onClick={()=>setLive(v=>!v)}>
            <span className={"th-dot "+(live?"th-dot--ok":"th-dot--idle")}/>{live?"指标自动更新":"已暂停"}
          </button>
          <button type="button" className="th-cmd-btn" aria-label="更新监测数据" disabled={busy} onClick={reset}>
            <Icon name="refresh"/>
          </button>
        </div>
      </div>

      <div className="th-tele-grid" aria-label="态势指标">
        <div className="th-tele th-tele--hero">
          <div className="th-tele__head"><span>{personal?"所选范围":"全站"} · 24 小时收录</span></div>
          <div className="th-tele__num ti-num">{count24}<small>条</small></div>
          <Spectrum values={hours}/>
        </div>
        <div className="th-tele">
          <div className="th-tele__head"><span>7 日累计情报</span></div>
          <div className="th-tele__num ti-num">{pulse?.week??"—"}<small>条</small></div>
          <div className="th-tele__foot">{personal?"当前关注范围":"全站公开动态"} · 按链接去重{pulse?.leads?" · 另有 "+pulse.leads+" 条标题线索":""}</div>
        </div>
        <Link className="th-tele th-tele--btn" to="#source-ranking">
          <div className="th-tele__head">7 日有更新的来源</div>
          <div className="th-tele__num ti-num">{pulse?.sources??"—"}<small>路</small></div>
          <div className="th-tele__foot">管理信源 <Icon name="arrow-right"/></div>
        </Link>
        <Link className="th-tele th-tele--btn" to={focused?"/team?view=sources":session?"/team?view=ledger":showHot?"/hot":"/all"}>
          <div className="th-tele__head">{focused?"7 日发文最多":session?"台账事件线索":"7 日发文最多"}</div>
          {session&&!focused?<><div className="th-tele__num ti-num">{ledger?.summary.events??"—"}<small>条</small></div>
            <div className="th-tele__foot">{personal?"个人资料":"公开资料"} · {ledger?.summary.entities??"—"} 个实体</div></>:
            <><strong className="truncate text-lg">{sources[0]?.[0]??"—"}</strong><div className="th-tele__foot">{focused?"管理信源包":showHot?"查看热点榜":"浏览全部动态"} <Icon name="arrow-right"/></div></>}
        </Link>
      </div>
    </section>

    {tickerItems.length>0&&<div className="th-ticker" aria-label="按来源和项目汇总快讯">
      <span className="th-ticker__badge"><Icon name="sparkle"/>快讯</span>
      <div className="th-ticker__viewport">
        <div className="th-ticker__track" style={{animationPlayState:live?undefined:"paused"}}>
          {[...tickerItems,...tickerItems].map((c,idx)=>c.repo&&c.updates?.length?
            <button type="button" key={c.url+"-"+idx} aria-expanded={expanded?.repo===c.repo}
              tabIndex={idx>=tickerItems.length?-1:0} className="th-ticker__item"
              onClick={()=>expand(project===c.repo?"":c.repo!)}>
              <time>{clock(new Date(c.observed).getTime())}</time>
              <span>{c.repo} · 近七日 {c.volume} 条</span><b>{c.kind} {expanded?.repo===c.repo?"−":"+"}</b>
            </button>:<a key={c.url+"-"+idx} className="th-ticker__item" href={c.url} target="_blank" rel="noreferrer">
            <time>{clock(new Date(c.observed).getTime())}</time>
            <span>{c.title}{c.volume&&c.volume>1?" · "+c.source+" 近七日 "+c.volume+" 篇":""}</span>
          </a>)}
        </div>
      </div>
    </div>}

    {expanded?.updates&&<section className="ti-card th-panel">
      <header className="th-panel__head"><h2>{expanded.repo} · 最近 {expanded.updates.length} 条</h2>
        <Button variant="text" onClick={()=>expand("")}>收起</Button></header>
      {expanded.updates.map(u=><div className="th-row" key={u.url}>
        <time className="ti-muted">{new Date(u.observed).toLocaleString("zh-CN")}</time>
        <span className="ti-tag">{u.kind}</span>
        <a className="ti-link" href={u.url} target="_blank" rel="noreferrer">{u.title} ↗</a>
      </div>)}
    </section>}
    <div className="th-dash">
      {!personal?<div className="min-w-0">{children}</div>:<section className="ti-card th-panel th-stream-card">
        <header className="th-panel__head">
          <h2><span className="th-pulse-tag"/>监测明细</h2>
          <div className="ti-segmented" role="group" aria-label="时间范围">
            {windows.map(([k,label])=><button type="button" key={k} aria-pressed={win===k} onClick={()=>{setWin(k);reset();}}>{label}</button>)}
          </div>
        </header>
        {(watches.length>1||packs.length>0)&&<div className="th-chips">
          {[{id:"",name:"全部"},...packs.map(p=>({id:p.id,name:"包 · "+p.name})),...watches].map(w=><button type="button" key={w.id} className="ti-chip" aria-pressed={watch===w.id}
            onClick={()=>{setWatch(w.id);navigate(w.id?"/team?view=mine&pack="+w.id:"/team?view=mine");setNow(0);setPulse(null);reset();}}>{w.name}</button>)}
        </div>}
        {focused&&<div className="th-row">
          <Link className="ti-link" to={"/team?view=ledger&pack="+watch}>包内台账</Link>
          <Link className="ti-link" to={"/team?view=brief&pack="+watch}>包内日报</Link>
          <Link className="ti-link" to={"/team?view=ask&pack="+watch}>包内问答</Link>
          <Link className="ti-link" to={"/team?view=wiki&page=atlas&scope=personal&pack="+watch}>知识页</Link>
          <Link className="ti-link" to="/team?view=monitor&page=quality">信源质量</Link>
        </div>}
        {!watches.length&&!packs.length&&<Link className="th-banner" to="/team?view=sources">配置第一个信源包 →</Link>}
        {!!pending&&<button type="button" className="th-banner" onClick={reset}>有新动态 · 点击更新</button>}
        {error&&<div className="th-void" role="alert">{error}</div>}
        {!error&&!visible.length&&<div className="th-void">{busy?"正在接收信号流…":"暂无信号"}</div>}
        <ol className="th-tl">{visible.flatMap(c=>{
          const ts=when(c),day=dayLabel(ts),fresh=now-ts<6*HOUR,rows:ReactNode[]=[];
          if(day!==lastDay){lastDay=day;rows.push(<li key={"d-"+day+c.url} className="th-tl__day">{day}</li>);}
          rows.push(<li key={c.url} className={"th-tl__item"+(fresh?" is-fresh":"")}>
            <div className="th-tl__rail">
              <time className="th-tl__time" dateTime={new Date(ts).toISOString()}>{clock(ts)}</time>
              <span className={"th-tl__node"+(fresh?" is-fresh":"")}/>
            </div>
            <div className="th-tl__body">
              <a className="th-tl__title" href={c.url} target="_blank" rel="noreferrer">{c.title}</a>
              {c.excerpt&&<p className="th-tl__excerpt">{c.excerpt}</p>}
              <div className="th-tl__meta">
                <b className="th-src-pill">{c.source}</b>{c.level==="summary"&&<span>仅摘要</span>}
                {c.revision>1&&<span className="ti-tag ti-tag--brand">v{c.revision}</span>}
                {c.tags.slice(0,3).map(t=><span key={t} className="ti-tag">{t}</span>)}
              </div>
            </div>
          </li>);
          return rows;
        })}</ol>
        {more&&<div className="th-more"><Button disabled={busy} onClick={()=>setOffset(offset+50)}>加载更多</Button></div>}
      </section>}

      <aside className="th-rail">
        {showHot&&!personal&&<HotTopics hours={hotEntries?.length?undefined:ranking?.windowHours}
          entries={hotEntries?.length?hotEntries:(ranking?.entries??[]).map(e=>({...e,storyPublicId:e.story.publicId,itemId:null,title:e.story.title}))}/>}
        <section className="ti-card th-panel th-radar-card">
          <header className="th-panel__head"><h2><Icon name="trend"/>{!focused&&session&&ledger?.entities.length?"活跃实体信号":"热门主题"}</h2><span className="th-code-tag">TOP {hot.length}</span></header>
          <div className="th-panel__body">{hot.length?<Rank rows={hot} onPick={n=>personal&&!focused?navigate("/team?view=ledger",{state:{entity:n}}):navigate("/all?q="+encodeURIComponent(n))}/>:<div className="th-void">暂无</div>}</div>
        </section>
        <section className="ti-card th-panel th-radar-card">
          <header className="th-panel__head"><h2 id="source-ranking"><Icon name="layers"/>7 日信源热度</h2><span className="th-code-tag">TOP {sources.length}</span></header>
          <div className="th-panel__body">{sources.length?<Rank rows={sources}/>:<div className="th-void">暂无</div>}</div>
        </section>
        {!focused&&session&&!!ledger?.events.length&&<section className="ti-card th-panel th-radar-card">
          <header className="th-panel__head"><h2><Icon name="clock"/>最近事件线索</h2><Button variant="text" onClick={()=>navigate("/team?view=ledger")}>台账 →</Button></header>
          <ul className="th-events">{ledger.events.slice(0,5).map(e=><li key={e.record_key+e.event_key}>
            <div className="th-events__head"><span className="ti-tag ti-tag--brand">{e.category}</span><span>{e.status}</span></div>
            <a href={e.url} target="_blank" rel="noreferrer">{(e.actor??"主体待核实")+" · "+e.stage}</a>
          </li>)}</ul>
        </section>}
      </aside>
    </div>
  </div>;
}

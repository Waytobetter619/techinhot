import {Replay,Bindings,consequences,type Impact} from "./PackLifecycle";
import {useEffect,useMemo,useRef,useState} from "react";
import {Link} from "react-router";
import {sourcePacks} from "@aihot/industry/source-packs";
import {Button,Input,Icon,request,filterSources} from "./ui";
import {QueryForm} from "./Collections";
import {PendingSources,Rules,Evidence,SourceList,SubmitSources,type Example,type Settings} from "./PackTools";
import {type Catalogue} from "./Discover";
import type {Watch} from "./Journal";

type News={id:string;source:string;source_id:string;title:string};
type Draft={settings?:Settings;name:string;full_feed:boolean;industry:string|null;terms:string[];sources:string[];watches:string[];articles:string[]};
type Pack=Draft & {id:string;version:number;subscription?:{industry:string;notice?:{message?:string;added?:string[];removed?:string[]}}};
type Preset=Draft & {key:string};
export type Library={items:Pack[];news:News[];featured?:Preset[]};
type Pick={id:string;name:string;score:number|null;reason:string;entities:string[];examples:News[];review?:string;decision:string};
type Props={token:string;catalogue:Catalogue;watches:Watch[];library:Library;editor:boolean;refresh:()=>Promise<void>;
  custom?:string|null;editId?:string|null;article:string;topic:string;monitor:(id:string)=>void};
const unique=(xs:string[])=>[...new Set(xs)];
const split=(text:string)=>unique(text.split(/[，,、;；\n]/).map(v=>v.trim()).filter(Boolean));
const empty=():Draft=>({name:"",full_feed:false,industry:null,terms:[],sources:[],watches:[],articles:[]});
function fields(p:Draft):Draft{
  const {name,full_feed,industry,terms,sources,watches,articles}=p;
  return {name,full_feed,industry,terms,sources,watches,articles,settings:p.settings};
}

function templates(pool:Catalogue["sources"]){
  const industries=unique([...pool.flatMap(s=>s.industries),...sourcePacks.filter(p=>pool.some(s=>p.sources.includes(s.id))).map(p=>p.industry)]);
  return industries.map(industry=>{
    const sample=sourcePacks.find(p=>p.industry===industry);
    const labelled=pool.filter(s=>s.industries.includes(industry));
    const sources=labelled.length?labelled:pool.filter(s=>sample?.sources.includes(s.id));
    const terms=unique(labelled.length?labelled.flatMap(s=>s.topics):sample?.terms??[]).filter(v=>v.trim()&&v.length<=80).slice(0,24);
    if(!terms.length&&!sources.length)terms.push(industry);
    return {...empty(),industry,name:industry,terms,sources:sources.map(s=>s.id)};
  });
}

function Recommendations({terms,token,selected,add}:{terms:string[];token:string;selected:string[];add:(id:string)=>void}){
  const [picks,set]=useState<Pick[]>([]),[message,show]=useState(""),[busy,lock]=useState(false);
  const [job,queue]=useState("");
  const [extra,expand]=useState<string[]>([]);
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,attempts=0;
    async function read(){
      try{
        const r=await request<{state:string;result?:{keywords:string[];assisted:boolean;leads:unknown[]}}>(token,"/investigations/"+job);
        if(!active)return;
        if(["created","active","retry"].includes(r.state)&&++attempts<100){timer=setTimeout(read,1500);return;}
        if(!r.result)throw new Error("任务未完成，请稍后重试或使用历史匹配。");
        const more=r.result.assisted?r.result.keywords.slice(1):[];
        const rows=await request<Pick[]>(token,"/packs/recommend","POST",{terms:unique([...terms,...more])});
        if(!active)return;
        expand(more);set(rows);
        show((r.result.assisted?"AI 已辅助扩词":"模型不可用，按本地历史匹配")+" · "+rows.length+" 个来源"+(r.result.leads.length?"，站外线索请到核验中心查看":""));
      }catch(e){if(active)show((e as Error).message);}
      if(active){queue("");lock(false);}
    }
    void read();return ()=>{active=false;clearTimeout(timer);};
  },[job,token,terms]);
  async function rank(ai:boolean){
    lock(true);show("");expand([]);set([]);
    try{
      if(ai){
        const {id}=await request<{id:string}>(token,"/investigations","POST",{kind:"suggest",query:terms.join("、")});
        queue(id);return;
      }
      const rows=await request<Pick[]>(token,"/packs/recommend","POST",{terms});
      set(rows);show(rows.length?"历史匹配 · "+rows.length+" 个来源":"未找到公开证据，可换词或手动选择信源。");
    }catch(e){show((e as Error).message);}
    lock(false);
  }
  return <div className="th-stack">
    <div className="th-row">
      <Button icon="sparkle" variant="primary" disabled={busy||!terms.length||terms.join("、").length>120} onClick={()=>rank(true)}>AI 推荐信源</Button>
      <Button disabled={busy||!terms.length||terms.length>24} onClick={()=>rank(false)}>历史匹配</Button>
    </div>
    {(busy||message)&&<div role="status">{busy?"正在核对发文与实体…":message}</div>}
    {!!extra.length&&<p>扩展词 · {extra.join("、")}</p>}
    <Results token={token} picks={picks} selected={selected} add={add} update={set}/>

  </div>;
}

function Results({token,picks,selected,add,update,remove}:{token:string;picks:Pick[];selected:string[];add:(id:string)=>void;
  update:(rows:Pick[])=>void;remove?:(id:string)=>void}){
  const [check,review]=useState(""),[busy,lock]=useState(false),[message,show]=useState("");
  async function approve(c:Pick){
    lock(true);show('');
    try{
      await request(token,"/candidates/"+c.review+"/review","POST",{decision:"approved",confirmed:true,sourceId:c.id});
      update(picks.map(r=>r.id===c.id?{...r,decision:"approved"}:r));review("");
    }catch(e){show((e as Error).message);}
    finally{lock(false);}
  }
  return <>
    {message&&<p role="alert">{message}</p>}
    <div hidden={!picks.length} className="bp-recommendations">{picks.map(c=><section key={c.id} className="bp-result">
      <div className="th-row"><h3 className="th-grow">{c.name}</h3><strong>{c.score===null?"仅标签":"历史匹配 "+c.score+" 分"}</strong></div>
      <p>{c.reason}</p>
      {!!c.entities.length&&<p>相关实体 · {c.entities.join("、")}</p>}
      {c.examples.map(n=><Link key={n.id} className="ti-link" target="_blank" rel="noreferrer" to={"/items/"+encodeURIComponent(n.id)}>{n.title} ↗</Link>)}
      {c.decision==="approved"?(selected.includes(c.id)?(remove?<Button onClick={()=>remove(c.id)}>已选 · 移除</Button>:<span>已选</span>):
        <Button onClick={()=>add(c.id)}>{remove?"已核验 · 选用":"加入草稿"}</Button>):
        check===c.id?<div className="th-row"><Button disabled={busy} onClick={()=>approve(c)}>已核对发布方和内容，确认通过</Button><Button variant="text" onClick={()=>review("")}>取消</Button></div>
        :<Button disabled={busy||!c.review} onClick={()=>review(c.id)}>{c.decision==="rejected"?"重新核验":"核验来源"}</Button>}
    </section>)}</div>
  </>;
}

type Pending={id:string;source_id:string|null;name:string;topic:string;reason:string;decision:string};
type ReviewBatch={draft:Draft;previous?:Pack;entries:Pending[]};

function ReviewDialog({batch,token,close,save}:{batch:ReviewBatch;token:string;close:()=>void;save:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [queue,set]=useState(batch.entries),[busy,lock]=useState(false),[error,fail]=useState("");
  useEffect(()=>{const el=dialog.current!;el.showModal();return ()=>el.close();},[]);
  async function verify(entry:Pending){
    lock(true);fail("");
    try{
      await request(token,"/candidates/"+entry.id+"/review","POST",{decision:"approved",confirmed:true,sourceId:entry.source_id});
      set(rows=>rows.filter(r=>r.id!==entry.id));
    }catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  return <dialog className="bp-review" ref={dialog} onCancel={close} aria-label="保存前核验">
    <div className="th-stack">
      <h2>核验「{batch.draft.name}」里的推荐来源</h2>
      <p>核对发布方和内容后，仍需确认启用。</p>
      {queue.map(c=><section key={c.id} className="bp-result">
        <h3>{c.name} · {c.decision==="rejected"?"曾搁置":"待核验"}</h3>
        <p>{c.topic} · {c.reason}</p>
        <Button disabled={busy} onClick={()=>verify(c)}>已核对，批准「{c.name}」</Button>
      </section>)}
      {error&&<p role="alert">{error}</p>}
      <div className="th-row">
        <Button onClick={close}>返回配置</Button>
        <Button variant="primary" disabled={busy||!!queue.length} onClick={save}>确认保存信源包</Button>
      </div>
    </div>
  </dialog>;
}

export function PackEditor({token,catalogue,watches,library,editor,refresh,article,topic,monitor,editId,custom}:Props){
  const current=editor?library.items.find(p=>p.id===editId):undefined;
  const seed=library.featured?.find(p=>p.key===custom);
  const [draft,put]=useState<Draft>(()=>current?fields(current):seed?fields(seed):({...empty(),name:topic,terms:topic?[topic]:[]}));
  const [editing,edit]=useState<Pack|undefined>(current),[terms,text]=useState(current?.terms.join("、")??seed?.terms.join("、")??topic);
  const [mode,select]=useState<"pool"|"url"|"saved"|"query">("pool"),[busy,lock]=useState(false),[error,fail]=useState("");
  type RecordRow={actor:string;restored_from:number|null;pack_id:string;version:number;action:string;recorded_at:string;snapshot:Draft;notes:{body:string;version:number;day:string}[]};
  const [history,showHistory]=useState<RecordRow[]>(),[imports,selectImports]=useState<string[]>([]);
  function difference(before:Draft,after:Draft){
    const out:string[]=[];
    for(const [k,label] of [["sources","信源"],["watches","检索关注"],["articles","资讯"],["terms","主题词"]] as const){
      const display=(id:string)=>sources.find(s=>s.id===id)?.name??watches.find(w=>w.id===id)?.name??library.news.find(n=>n.id===id)?.title??id;
      const added=after[k].filter(i=>!before[k].includes(i)),removed=before[k].filter(i=>!after[k].includes(i));
      if(added.length)out.push("新增"+label+" · "+added.map(display).join("、"));
      if(removed.length)out.push("移除"+label+" · "+removed.map(display).join("、"));
    }
    if(before.name!==after.name)out.push("更名为 "+after.name);
    if(before.industry!==after.industry)out.push("产业 · "+(after.industry||"不限"));
    if(before.full_feed!==after.full_feed)out.push(after.full_feed?"不限制主题词":"按主题词筛选");
    if(JSON.stringify(before.settings??{})!==JSON.stringify(after.settings??{}))out.push("筛选规则或自定义标签有变更");
    return out;
  }
  async function restore(h:RecordRow,p:Pack,commit:boolean){
    lock(true);fail("");
    try{
      const impact=await request<Impact>(token,"/packs/"+p.id+"/impact");
      if(impact.version!==p.version)throw new Error("配置已变化，请刷新后查看");
      if(!commit){
        choose(fields(h.snapshot),p);
        const result=await request<NonNullable<typeof trial>>(token,"/packs/preview","POST",fields(h.snapshot));
        preview({...result,key:JSON.stringify(fields(h.snapshot))});form.current?.scrollIntoView({block:"start"});return;
      }
      if(!window.confirm(["将 v"+h.version+" 的配置恢复为新版本 v"+(p.version+1)+"，保留 "+impact.notes+" 版笔记。",consequences(impact),...difference(p,h.snapshot)].join("\n")))return;
      await request(token,"/packs/"+p.id+"/restore","POST",{version:p.version,from:h.version,confirmed:true,impact:impact.stamp});
      await refresh();showHistory(undefined);monitor(p.id);
    }catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  const [origin,fromPack]=useState("");
  const original=library.items.find(p=>p.id===origin);
  function merge(){
    if(!original)return;
    const added=imports.filter(id=>!draft.sources.includes(id)&&!draft.watches.includes(id));
    const tags=(original.settings?.overrides??[]).filter(o=>added.includes(o.id))
      .map(o=>({...o,mode:"inherit" as const,rules:[]}));
    change({sources:unique([...draft.sources,...original.sources.filter(id=>added.includes(id))]),
      watches:unique([...draft.watches,...original.watches.filter(id=>added.includes(id))]),
      settings:{...draft.settings,overrides:[...(draft.settings?.overrides??[]),...tags]}});
    selectImports([]);fromPack("");
  }
  const [trial,preview]=useState<{key:string;hits:number;total:number;excluded:Example[]|null;examples:Example[]|null}>();
  const [prior,remember]=useState<{draft:Draft;editing?:Pack}>();
  const [url,enter]=useState("");
  const [target,pick]=useState("");
  const [batch,reviewBatch]=useState<ReviewBatch>();
  const [news,load]=useState<News>(),[industry,find]=useState("");
  const form=useRef<HTMLDivElement>(null);
  const {sources}=catalogue;
  const presets:Preset[]=library.featured??templates(sources).map(p=>({...p,key:""}));
  const [expanded,expand]=useState(""),[matches,rank]=useState<Pick[]>([]);
  const q=industry.trim().toLowerCase();
  const matching=presets.filter(p=>[p.name,...p.terms].some(v=>v.toLowerCase().includes(q)));
  const my=library.items.filter(p=>[p.name,...p.terms,...(p.settings?.overrides??[]).flatMap(o=>o.tags)].some(v=>v.toLowerCase().includes(q)));
  useEffect(()=>{
    rank([]);
    if(!q)return;
    let live=true;
    const timer=setTimeout(()=>request<Pick[]>(token,"/market","POST",{q})
      .then(rows=>{if(live&&Array.isArray(rows))rank(rows);}).catch(()=>{if(live)fail("推荐暂不可用，仍可搜索名称和标签");}),350);
    return ()=>{clearTimeout(timer);live=false;};
  },[q,token]);
  const catalogueMatches=sources.filter(s=>filterSources(s,q)||matches.some(m=>m.id===s.id));
  const personal=watches.filter(w=>w.kind!=="topic");
  const ruleItems=[...draft.sources,...draft.watches].map(id=>({id,name:sources.find(s=>s.id===id)?.name??personal.find(w=>w.id===id)?.name??id}));
  const groups=[...(draft.settings?.global??[]),...(draft.settings?.overrides??[]).flatMap(o=>o.rules)];
  const validRules=groups.every(g=>g.words.length>0&&g.words.length<=16&&g.words.every(w=>w.length<=80));
  const words=useMemo(()=>split(terms),[terms]);
  const count=draft.sources.length+draft.watches.length;
  const canSave=validRules&&!!draft.name.trim()&&!!(count+words.length+draft.articles.length+(draft.settings?.requests?.length??0))&&words.length<=24&&words.every(t=>t.length<=80);
  const payload={...draft,terms:words},key=JSON.stringify(payload);
  async function estimate(){
    lock(true);fail("");
    try{preview({...await request<NonNullable<typeof trial>>(token,"/packs/preview","POST",payload),key});}
    catch{fail("预览失败，请检查信源与主题词。");}finally{lock(false);}
  }
  const change=(v:Partial<Draft>)=>put(p=>({...p,...v}));
  const pending=(id:string)=>change({settings:{...draft.settings,requests:unique([...(draft.settings?.requests??[]),id])}});
  function toggle(k:"sources"|"watches"|"articles",id:string){
    const ids=draft[k],removing=ids.includes(id);
    change({[k]:removing?ids.filter(x=>x!==id):[...ids,id],
      settings:removing&&k!=="articles"&&draft.settings?{...draft.settings,overrides:draft.settings.overrides?.filter(o=>o.id!==id)}:draft.settings});
  }
  function choose(d:Draft,p?:Pack){
    find("");selectImports([]);fromPack("");remember({draft:{...draft,terms:words},editing});edit(p);put(fields(d));text(d.terms.join("、"));select("pool");fail("");
  }
  useEffect(()=>{
    if(!article)return;
    let active=true;
    request<News>(token,"/pack-news?id="+encodeURIComponent(article)).then(n=>{if(active)load(n);})
      .catch(()=>{if(active)fail("这条资讯已不可用，请返回列表重新选择。");});
    return ()=>{active=false;};
  },[article,token]);
  async function save(data:Draft,previous?:Pack,checked=false){
    lock(true);fail("");
    try{
      const added=data.sources.filter(id=>!previous?.sources.includes(id));
      if(added.length&&!checked){
        const {candidates}=await request<{candidates:Pending[]}>(token,"/discovery");
        const entries=candidates.filter(c=>c.source_id&&added.includes(c.source_id)&&c.decision!=="approved");
        if(entries.length){reviewBatch({draft:data,previous,entries});return;}
      }
      let stamp:string|undefined;
      if(previous){
        const impact=await request<Impact>(token,"/packs/"+previous.id+"/impact");
        if(impact.version!==previous.version)throw new Error("信源包已变化，请刷新后再编辑");
        stamp=impact.stamp;
        if(!window.confirm(["更新「"+previous.name+"」？",previous.subscription?"此包将转为独立配置，不再跟随精选包。":"",...difference(previous,data),consequences(impact)].filter(Boolean).join("\n")))return;
      }
      const result=await request<{id:string}>(token,"/packs"+(previous?"/"+previous.id:""),previous?"PATCH":"POST",
        previous?{version:previous.version,pack:data,impact:stamp}:data);
      await refresh();showHistory(undefined);monitor(result.id);
    }catch(e){fail((e as Error).message);}
    finally{lock(false);}
  }
  async function remove(p:Pack){
    lock(true);fail("");
    try{
      const impact=await request<Impact>(token,"/packs/"+p.id+"/impact");
      if(impact.version!==p.version)throw new Error("信源包已变化，请刷新后再试");
      if(!window.confirm("删除「"+p.name+"」？\n"+consequences(impact,true)))return;
      await request(token,"/packs/"+p.id,"DELETE",{version:p.version,notes:impact.notes,monitoring:impact.monitoring,impact:impact.stamp});
      if(p.id===editing?.id)choose(empty());showHistory(undefined);await refresh();
    }
    catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  const destination=library.items.find(p=>p.id===target);
  function insert(key:"articles"|"sources"|"terms",value:string){
    const pack=destination?fields(destination):{...empty(),name:(news?.source||topic)+" · 关注"};
    void save({...pack,full_feed:key==="terms"?false:pack.full_feed,[key]:unique([...pack[key],value])},destination);
  }
  return <div className="bp-studio th-stack">
    {batch&&<ReviewDialog batch={batch} token={token} close={()=>reviewBatch(undefined)}
      save={()=>{reviewBatch(undefined);void save(batch.draft,batch.previous,true);}}/>}
    {error&&<p role="alert">{error}</p>}
    <Input aria-label="搜索信源包和信源" maxLength={80} placeholder="搜索信源包、信源或主题词" value={industry} onChange={e=>{find(e.target.value);expand("");}}/>
    {!!matching.length&&<><h2>精选信源包</h2>
    <div className="bp-presets">{matching.map(p=>{
      const subscribed=library.items.find(i=>i.subscription?.industry===p.industry);
      const opened=expanded===p.name;
      return <section className="bp-template" key={p.name}>
        <Button variant="text" aria-expanded={opened} onClick={()=>expand(opened?"":p.name)}>{p.name} · {p.sources.length} 个信源</Button>
        <small>{p.terms.slice(0,4).join(" / ")}</small>
        {opened&&<><div className="bp-sources">{p.sources.map(id=><p key={id}>{sources.find(s=>s.id===id)?.name}</p>)}</div>
          <div className="th-row">{editor&&<>{p.key&&<Link className="ti-btn ti-btn--primary" to={"/team?view=monitor"+(subscribed?"":"&preset="+p.key)}>{subscribed?"查看监测":"订阅"}</Link>}
          <Button disabled={busy} onClick={()=>{choose({...p,full_feed:true});form.current?.scrollIntoView({block:"start"});}}>编辑为自定义包</Button></>}</div></>}
      </section>;
    })}</div></>}
    {(!q||!!my.length)&&<><div className="th-row"><h2 className="th-grow">我的信源包</h2>
      <Button onClick={()=>history?showHistory(undefined):request<RecordRow[]>(token,"/pack-history").then(showHistory).catch(e=>fail(e.message))}>{history?"收起历史":"修改记录"}</Button>{editor&&<Button icon="plus" onClick={()=>choose(empty())}>新建空白包</Button>}</div>
    {history&&<section className="th-stack">{!history.length&&"暂无修改记录"}{history.map(h=>{
      const live=library.items.find(p=>p.id===h.pack_id);
      const next=history.find(n=>n.pack_id===h.pack_id&&n.version===h.version+1)?.snapshot??live;
      return <details key={h.pack_id+h.version}>
      <summary>{h.snapshot.name} · v{h.version} · {h.action==="deleted"?"删除前":"修改前"} · {new Date(h.recorded_at).toLocaleString()} · {h.actor}</summary>
      {h.restored_from&&<p>恢复自 v{h.restored_from}</p>}
      {next&&difference(h.snapshot,next).map(d=><p key={d}>{d}</p>)}
      {live&&editor&&h.action==="edited"&&<div className="th-row">
        <Button disabled={busy} onClick={()=>restore(h,live,false)}>预览恢复效果</Button>
        <Button disabled={busy} onClick={()=>restore(h,live,true)}>恢复此版本</Button>
      </div>}
      {live&&h.action==="edited"&&<Replay token={token} id={live.id} version={h.version}/>}
      <p>{h.snapshot.sources.length+h.snapshot.watches.length} 个信源 · {h.snapshot.terms.join("、")||"不限主题"}</p>
      {h.notes.map(n=><p key={n.day+n.version}>{n.day} · v{n.version} · {n.body}</p>)}
    </details>})}</section>}
    {editor&&(news||topic)&&<section className="bp-capture th-stack">
      <h2>{news?.title||topic}</h2>
      <div className="th-row">
        <select className="ti-input" aria-label="加入哪个信源包" value={target} onChange={e=>pick(e.target.value)}>
          <option value="">新建「{news?.source||topic} · 关注」</option>
          {library.items.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {news?<><Button disabled={busy} variant="primary" onClick={()=>insert("articles",news.id)}>收录这篇新闻</Button>
          <Button disabled={busy} onClick={()=>insert("sources",news.source_id)}>持续跟踪 · {news.source}</Button></>:
          <Button disabled={busy} variant="primary" onClick={()=>insert("terms",topic)}>加入这个主题</Button>}
      </div>
    </section>}
    {my.length>0&&<div className="bp-library">{my.map(p=><div className="th-row" key={p.id}>
      {p.subscription?.notice&&<div role="status">{p.subscription.notice.message||("精选包已更新 · 新增 "+(p.subscription.notice.added??[]).map(id=>sources.find(s=>s.id===id)?.name??id).join("、")+" · 移除 "+(p.subscription.notice.removed??[]).join("、"))}
        <Button onClick={()=>request(token,"/packs/"+p.id+"/ack","POST",{version:p.version}).then(refresh).catch(e=>fail(e.message))}>知道了</Button></div>}
      <button className="th-grow" onClick={()=>monitor(p.id)}>{p.name} ↗</button>
      <span className="ti-muted">{p.sources.length+p.watches.length} 个信源 · {p.full_feed&&p.sources.length+p.watches.length?"全量监测":p.terms.length+" 个筛选词"} · {p.articles.length} 篇</span>
      {editor&&<><Button variant="text" onClick={()=>choose(p,p)}>编辑</Button><Button onClick={()=>choose({...fields(p),name:p.name.slice(0,75)+" 副本"})}>完整复制</Button><Button variant="ghost" onClick={()=>remove(p)} disabled={busy}>删除</Button></>}
    </div>)}</div>}
    {!q&&editor&&<Bindings token={token} packs={library.items}/>}</>}
    {q&&<><SourceList token={token} sources={catalogueMatches} market={{query:q,matches}} selected={draft.sources} add={id=>{toggle("sources",id);find("");form.current?.scrollIntoView({block:"start"});}}/>
      <Button onClick={()=>find("")}>退出搜索</Button></>}
    <div hidden={!!q}>{!editor?<p>当前为只读账号，可查看监测结果。配置信源包需要编辑权限。</p>:<>
      <details><summary>用自然语言挖掘信源</summary><QuestionDiscovery token={token} address={s=>{enter(s);select("url");form.current?.scrollIntoView({block:"start"});}}
        keyword={s=>{text(unique([...words,s]).join("、"));change({name:draft.name||s,full_feed:false});form.current?.scrollIntoView({block:"start"});}} apply={next=>{
        if((editing||draft.name||terms||count||draft.articles.length)&&!window.confirm("用问题生成的新草稿替换当前编辑内容？已保存的包不会改变。"))return;
        choose(next);form.current?.scrollIntoView({block:"start"});
      }}/>
      </details>
      <div className="bp-columns" ref={form}>
        <div className="th-stack ti-card ti-card--pad">
          <h2>{editing?"编辑信源包":"自由配置"}</h2>
          {editing?.subscription&&<Button onClick={()=>choose({...payload,name:draft.name.slice(0,75)+" 副本"})}>另存副本，保留原订阅</Button>}
          <div className="bp-fields">
            <label>信源包名称<Input maxLength={80} placeholder="例如 城市更新观察" value={draft.name} onChange={e=>change({name:e.target.value})}/></label>
            <label>产业（选填）<Input maxLength={80} list="bp-industries" placeholder="不限产业" value={draft.industry??""} onChange={e=>change({industry:e.target.value||null})}/></label>
            <datalist id="bp-industries">{presets.map(p=><option key={p.name}>{p.name}</option>)}</datalist>
          </div>
          {news&&<div className="th-hint th-stack"><b>{news.title}</b><div className="th-row">
            <Button onClick={()=>toggle("articles",news.id)}>{draft.articles.includes(news.id)?"移除这条新闻":"只加入这条新闻"}</Button>
            <Button onClick={()=>toggle("sources",news.source_id)}>{draft.sources.includes(news.source_id)?"移除发布方":"跟踪发布方"} · {news.source}</Button>
          </div></div>}
          {topic&&!words.includes(topic)&&<Button onClick={()=>text([...words,topic].join("、"))}>加入主题 · {topic}</Button>}
          <label>主题词（选填）<Input placeholder="用逗号分隔，匹配任意一个词" value={terms} onChange={e=>text(e.target.value)}/></label>
          {!!count&&!!words.length&&<label className="th-option"><input type="checkbox" checked={draft.full_feed} onChange={e=>change({full_feed:e.target.checked})}/>接收所选来源全部动态，主题词仅用于推荐</label>}
          {!!library.items.length&&<details><summary>从其他信源包部分导入</summary>
            <select className="ti-input" aria-label="导入自" value={origin} onChange={e=>{fromPack(e.target.value);selectImports([]);}}>
              <option value="">选择信源包</option>{library.items.filter(p=>p.id!==editing?.id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {original&&<div className="th-stack">{[...original.sources,...original.watches].map(id=><label key={id}>
              <input type="checkbox" disabled={draft.sources.includes(id)||draft.watches.includes(id)} checked={imports.includes(id)} onChange={()=>selectImports(imports.includes(id)?imports.filter(i=>i!==id):[...imports,id])}/>
              {sources.find(s=>s.id===id)?.name??personal.find(w=>w.id===id)?.name??"已失效"}</label>)}
              <Button disabled={!imports.length} onClick={merge}>导入所选信源及标签</Button></div>}
          </details>}
          <Recommendations key={words.join("、")} token={token} terms={words} selected={draft.sources} add={id=>toggle("sources",id)}/>
          <div className="th-row">{(["pool","saved","url","query"] as const).map((k,i)=><button key={k} type="button" className="ti-chip" aria-pressed={mode===k} onClick={()=>select(k)}>{["公共信源池","已关注信源","添加网址","论文与开源项目"][i]}</button>)}</div>
          {mode==="query"?<QueryForm token={token} pending={pending}/>:mode==="url"?<SubmitSources pending={pending} token={token} key={url} initial={url}
            select={id=>change({sources:unique([...draft.sources,id])})}/>:mode==="saved"?<div className="bp-sources">{personal.length?personal.map(w=><label key={w.id}><input type="checkbox" checked={draft.watches.includes(w.id)} onChange={()=>toggle("watches",w.id)}/>{w.name}</label>):"暂无已关注信源"}</div>:
            <SourceList token={token} sources={sources} selected={draft.sources} add={id=>toggle("sources",id)}/>}
          <PendingSources token={token} ids={draft.settings?.requests??[]} update={requests=>change({settings:{...draft.settings,requests}})}
            select={id=>change({watches:unique([...draft.watches,id])})}/>
          <Rules key={JSON.stringify([editing?.id,prior?.draft.name])} items={ruleItems} value={draft.settings??{}} update={settings=>change({settings})}/>
          {!validRules&&<p role="alert">每条规则需要 1 至 16 个词，每词不超过 80 字。</p>}
        </div>
        <aside className="ti-card ti-card--pad th-stack">
          <div className="th-row"><Icon name="layers"/><h2>{draft.name||"待保存的信源包"}</h2></div>
          <p>{draft.industry||"不限产业"} · {count} 个信源 · {words.length} 个词 · {draft.articles.length} 篇</p>
          <p className="ti-muted">{draft.settings?.requests?.length?"待核验的来源获批后自动加入。":count?(words.length&&!draft.full_feed?"按主题词和筛选规则预览。":"按筛选规则预览。"):words.length?"在整个公共池持续匹配主题词。":"仅保存选中的新闻。"}加入的新闻可单独保留至撤稿。</p>
          <div className="th-row">{words.map(t=><button className="ti-chip" key={t} onClick={()=>text(words.filter(v=>v!==t).join("、"))}>{t} ×</button>)}</div>
          <div className="bp-selection">{(["sources","watches","articles"] as const).map(k=>draft[k].map(id=><button key={k+id} onClick={()=>toggle(k,id)}>
            <span>{(k==="sources"?sources.find(s=>s.id===id)?.name:k==="watches"?personal.find(w=>w.id===id)?.name:
              [...library.news,...(news?[news]:[])].find(n=>n.id===id)?.title)||"已失效，请移除"}</span> ×</button>))}</div>
          <div className="th-row">
            <Button disabled={!canSave||busy} onClick={estimate}>预览近 7 天</Button>
            {prior&&<Button disabled={busy} onClick={()=>{choose(prior.draft,prior.editing);remember(undefined);}}>撤销替换</Button>}
          </div>
          {trial?.key===key&&<div>
            <strong>命中 {trial.hits} 篇 · 排除 {trial.total-trial.hits} 篇</strong>
            {[trial.examples,trial.excluded].map((rows,n)=>rows?.length?<details key={n}><summary>{n?"已排除":"命中"}示例</summary>
              {rows.map(r=><Evidence key={r.url} row={r}/>)}</details>:null)}
          </div>}
          <Button variant="primary" disabled={!canSave||busy} onClick={()=>save({...draft,name:draft.name.trim(),industry:draft.industry?.trim()||null,terms:words},editing,false)}>{editing?"保存修改":"保存信源包"}</Button>
          {editing&&<Button onClick={()=>choose(empty())}>取消编辑</Button>}
          {!canSave&&<small>请填写包名，选择信源、新闻或主题词。最多 24 个词，每词 80 字。</small>}
          {error&&<p className="bp-error">{error}</p>}
        </aside>
      </div>
    </>}
  </div>
  </div>;
}

type Plan={name:string;industry:string|null;entities:string[];keywords:string[];signals:string[];assisted:boolean;
  leads:{name:string;reason:string;query:string}[]};
const questions=["英伟达 GPU 出口限制有哪些新变化？","OpenAI 最近发布了哪些模型？","机器人灵巧手有哪些量产进展？"];

function QuestionDiscovery({token,apply,address,keyword}:{token:string;address:(s:string)=>void;keyword:(s:string)=>void;apply:(draft:Draft)=>void}){
  const [query,ask]=useState(""),[job,queue]=useState(""),[busy,lock]=useState(false),[message,show]=useState("");
  const [plan,parse]=useState<Plan>(),[terms,edit]=useState(""),[picks,set]=useState<Pick[]>([]),[selected,select]=useState<string[]>([]);
  const words=split(terms);
  const valid=words.length>0&&words.length<=24&&words.every(t=>t.length<=80);
  const changed=terms!==plan?.keywords.join("、");
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,attempts=0;
    async function read(){
      try{
        const r=await request<{state:string;result?:Plan}>(token,"/investigations/"+job);
        if(!active)return;
        if(["created","active","retry"].includes(r.state)&&++attempts<160){timer=setTimeout(read,1500);return;}
        if(!r.result)throw new Error("问题解析未完成，请稍后再试。");
        const result=r.result;
        parse(result);edit(result.keywords.join("、"));
        const rows=result.keywords.length?await request<Pick[]>(token,"/packs/recommend","POST",{terms:result.keywords}):[];
        if(!active)return;
        set(rows);show(rows.length?"":"没有匹配的来源，请补充具体主体或主题词。");
      }catch(e){if(active)show((e as Error).message);}
      if(active){queue("");lock(false);}
    }
    void read();return ()=>{active=false;clearTimeout(timer);};
  },[job,token]);
  async function start(localOnly:boolean){
    lock(true);show("");parse(undefined);set([]);select([]);
    try{
      const {id}=await request<{id:string}>(token,"/investigations","POST",{kind:"question",query:query.trim(),localOnly});
      queue(id);
    }catch(e){show((e as Error).message);lock(false);}
  }
  async function rerank(){
    if(!plan||!valid)return;
    lock(true);show("");set([]);select([]);
    try{
      const rows=await request<Pick[]>(token,"/packs/recommend","POST",{terms:words});
      set(rows);edit(words.join("、"));parse({...plan,keywords:words});
      if(!rows.length)show("没有匹配的来源，请换词后重试。");
    }catch(e){show((e as Error).message);}
    finally{lock(false);}
  }
  function change(value:string){ask(value);parse(undefined);set([]);show("");select([]);}
  const value=query.trim(),isAddress=/^https?:\/\//i.test(value);
  return <section className="bp-capture th-stack" aria-label="按问题挖掘信源">
    <h2>你想持续了解什么？</h2>
    <Input aria-label="研究问题" placeholder="输入问题、主题词或公开信源网址" maxLength={300} disabled={busy}
      value={query} onChange={e=>change(e.target.value)}/>
    <details><summary>问题示例</summary><div className="th-row">{questions.map(q=><button className="ti-chip" key={q} disabled={busy} onClick={()=>change(q)}>{q}</button>)}</div></details>
    {isAddress?<Button variant="primary" onClick={()=>address(value)}>核对网址并准备试采</Button>:<div className="th-row">
      {value.length>0&&value.length<=80&&<Button disabled={busy} onClick={()=>keyword(value)}>用作筛选词</Button>}
      <Button variant="primary" icon="sparkle" disabled={busy||query.trim().length<2} onClick={()=>start(false)}>AI 挖掘信源</Button>
      <Button disabled={busy||query.trim().length<2} onClick={()=>start(true)}>本地匹配</Button>
    </div>}
    {(busy||message)&&<p role="status">{busy?"正在解析问题、匹配历史发文和实体…":message}</p>}
    {plan&&!busy&&<>
      <h3>{plan.name||"请补充主题词"} · {plan.assisted?"AI 拆解":"本地拆解"}{plan.industry&&" · "+plan.industry}</h3>
      {!!plan.entities.length&&<p>核心主体 · {plan.entities.join("、")}</p>}
      {!!plan.signals.length&&<p>建议观察 · {plan.signals.join(" / ")}</p>}
      <label>监测词（用顿号分隔，命中任一词）<Input aria-label="问题监测词" value={terms} onChange={e=>edit(e.target.value)}/></label>
      {changed&&<div className="th-row"><Button disabled={!valid} onClick={rerank}>按新词重新匹配</Button>
        <small>修改后请重新选择来源。最多 24 个词，每词 80 字。</small></div>}
      {!!plan.leads.length&&<details><summary>站外线索 · {plan.leads.length} 条，仅供人工核查</summary>
        {plan.leads.map(l=><p key={l.name}>{l.name} · {l.reason} · 建议检索「{l.query}」</p>)}
        <p>请在核验中心核对官方网址，再单独试采和确认。</p>
      </details>}
      {!changed&&!!picks.length&&<>
        <p>近 90 天匹配 {picks.length} 个来源 · 请打开样文核对发布方与内容，通过后再选用。</p>
        <Results token={token} picks={picks} selected={selected} update={set}
          add={id=>select(ids=>unique([...ids,id]))} remove={id=>select(ids=>ids.filter(v=>v!==id))}/>
        <div className="th-row"><Button variant="primary" disabled={!selected.length} onClick={()=>apply({...empty(),
          name:plan.name||words[0]!,industry:plan.industry,terms:words,sources:selected})}>生成信源包草稿（{selected.length}）</Button>
          <small>可继续调整，点击「保存并监测」后生效。</small></div>
      </>}
    </>}
  </section>;
}

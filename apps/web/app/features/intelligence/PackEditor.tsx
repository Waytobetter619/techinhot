import {useEffect,useMemo,useRef,useState} from "react";
import {Link} from "react-router";
import {sourcePacks} from "@aihot/industry/source-packs";
import {Button,Input,Icon,filterSources,request} from "./ui";
import {Discover,type Catalogue} from "./Discover";
import type {Watch} from "./Journal";

type News={id:string;source:string;source_id:string;title:string};
type Draft={name:string;full_feed:boolean;industry:string|null;terms:string[];sources:string[];watches:string[];articles:string[]};
type Pack=Draft & {id:string;version:number};
export type Library={items:Pack[];news:News[]};
type Pick={id:string;name:string;score:number|null;reason:string;entities:string[];examples:News[];review?:string;decision:string};
type Props={token:string;catalogue:Catalogue;watches:Watch[];library:Library;editor:boolean;refresh:()=>Promise<void>;
  article:string;topic:string;monitor:(id:string)=>void};
const unique=(xs:string[])=>[...new Set(xs)];
const split=(text:string)=>unique(text.split(/[，,、;；\n]/).map(v=>v.trim()).filter(Boolean));
const empty=():Draft=>({name:"",full_feed:false,industry:null,terms:[],sources:[],watches:[],articles:[]});
function fields(p:Draft):Draft{
  const {name,full_feed,industry,terms,sources,watches,articles}=p;
  return {name,full_feed,industry,terms,sources,watches,articles};
}

function templates(pool:Catalogue["sources"]){
  const industries=unique([...pool.flatMap(s=>s.industries),...sourcePacks.map(p=>p.industry)]);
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
  const [job,queue]=useState(""),[check,review]=useState("");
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
    lock(true);review("");show("");expand([]);set([]);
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
  async function approve(c:Pick){
    lock(true);
    try{
      await request(token,"/candidates/"+c.review+"/review","POST",{decision:"approved",confirmed:true,sourceId:c.id});
      set(rows=>rows.map(r=>r.id===c.id?{...r,decision:"approved"}:r));review("");
    }catch(e){show((e as Error).message);}
    finally{lock(false);}
  }
  return <div className="th-stack">
    <div className="th-row">
      <Button icon="sparkle" variant="primary" disabled={busy||!terms.length||terms.join("、").length>120} onClick={()=>rank(true)}>AI 推荐信源</Button>
      <Button disabled={busy||!terms.length||terms.length>24} onClick={()=>rank(false)}>仅按历史匹配</Button>
    </div>
    <p className="ti-muted">AI 会将主题词发给团队模型辅助扩词，最多 120 字。推荐不会启动采集。</p>
    <details><summary>分数怎么算？</summary><p className="ti-muted">近 90 天每个来源最多 100 篇公开资讯，按网址去重。匹配度为标题、摘要或标签命中任一词的篇数占比。关联度为含相关实体的篇数占有实体记录的篇数比例。实体名或别名直接匹配，或至少在两篇命中文章中出现且命中率达到一半。综合分按 65% 匹配度和 35% 关联度加权，再乘以篇数 ÷（篇数 + 3）。缺少实体记录时仅用匹配度，只有标签时不打分。扩展词只用于推荐。</p></details>
    {(busy||message)&&<div role="status">{busy?"正在核对发文与实体…":message}</div>}
    {!!extra.length&&<p>扩展词 · {extra.join("、")}</p>}
    <div hidden={!picks.length} className="bp-recommendations">{picks.map(c=><section key={c.id} className="bp-result">
      <div className="th-row"><h3 className="th-grow">{c.name}</h3><strong>{c.score===null?"仅标签":c.score+" 分"}</strong></div>
      <p>{c.reason}</p>
      {!!c.entities.length&&<p>相关实体 · {c.entities.join("、")}</p>}
      {c.examples.map(n=><Link key={n.id} className="ti-link" target="_blank" rel="noreferrer" to={"/items/"+encodeURIComponent(n.id)}>{n.title} ↗</Link>)}
      {selected.includes(c.id)?<span>已选</span>:c.decision==="approved"?<Button onClick={()=>add(c.id)}>加入草稿</Button>:
        check===c.id?<div className="th-row"><Button disabled={busy} onClick={()=>approve(c)}>已核对发布方和内容，确认通过</Button><Button variant="text" onClick={()=>review("")}>取消</Button></div>
        :<Button disabled={busy} onClick={()=>review(c.id)}>{c.decision==="rejected"?"重新核验":"核验来源"}</Button>}
    </section>)}</div>
  </div>;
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
      <p>以下来源曾被推荐。请逐项核对发布方和内容，核验本身不会启用监测。</p>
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

export function PackEditor({token,catalogue,watches,library,editor,refresh,article,topic,monitor}:Props){
  const [draft,put]=useState<Draft>(()=>({...empty(),name:topic,terms:topic?[topic]:[]}));
  const [editing,edit]=useState<Pack>(),[terms,text]=useState(topic),[filter,search]=useState("");
  const [mode,select]=useState<"pool"|"url"|"saved">("pool"),[busy,lock]=useState(false),[error,fail]=useState("");
  const [target,pick]=useState("");
  const [batch,reviewBatch]=useState<ReviewBatch>();
  const [news,load]=useState<News>(),[industry,find]=useState("");
  const {sources}=catalogue;
  const presets=templates(sources);
  const matching=presets.filter(p=>p.name.toLowerCase().includes(industry.trim().toLowerCase()));
  const personal=watches.filter(w=>w.kind!=="topic");
  const visible=sources.filter(s=>filterSources(s,filter));
  const words=useMemo(()=>split(terms),[terms]);
  const count=draft.sources.length+draft.watches.length;
  const canSave=!!draft.name.trim()&&!!(count+words.length+draft.articles.length)&&words.length<=24&&words.every(t=>t.length<=80);
  const change=(v:Partial<Draft>)=>put(p=>({...p,...v}));
  function toggle(k:"sources"|"watches"|"articles",id:string){
    const ids=draft[k];change({[k]:ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]});
  }
  function choose(d:Draft,p?:Pack){
    edit(p);put(fields(d));text(d.terms.join("、"));search("");select("pool");fail("");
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
      const result=await request<{id:string}>(token,"/packs"+(previous?"/"+previous.id:""),previous?"PATCH":"POST",
        previous?{version:previous.version,pack:data}:data);
      await refresh();monitor(result.id);
    }catch(e){fail((e as Error).message);}
    finally{lock(false);}
  }
  async function remove(p:Pack){
    if(!window.confirm("删除「"+p.name+"」？独立关注的信源、采集历史和其他包会保留。"))return;
    lock(true);fail("");
    try{await request(token,"/packs/"+p.id,"DELETE",{version:p.version});if(p.id===editing?.id)choose(empty());await refresh();}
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
    <div className="th-row"><h1 className="th-grow">我的信源包</h1>{editor&&<Button icon="plus" onClick={()=>choose(empty())}>新建空白包</Button>}</div>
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
      <p className="ti-muted">收录新闻只保留这一篇，跟踪发布方会持续接收新内容。也可在下方自定义配置。</p>
    </section>}
    {error&&<p role="alert">{error}</p>}
    {library.items.length>0&&<div className="bp-library">{library.items.map(p=><div className="th-row" key={p.id}>
      <button className="th-grow" onClick={()=>monitor(p.id)}>{p.name} ↗</button>
      <span className="ti-muted">{p.sources.length+p.watches.length} 个信源 · {p.terms.length} 个词 · {p.articles.length} 篇</span>
      {editor&&<><Button variant="text" onClick={()=>choose(p,p)}>编辑</Button><Button variant="ghost" onClick={()=>remove(p)} disabled={busy}>删除</Button></>}
    </div>)}</div>}
    {!editor?<p>当前为只读账号，可查看监测结果。配置信源包需要编辑权限。</p>:<>
      <div className="th-row"><h2 className="th-grow">从产业样例开始</h2><Input aria-label="筛选产业" placeholder="筛选产业，可跳过" value={industry} onChange={e=>find(e.target.value)}/></div>
      <div className="bp-presets">{matching.map(p=><section key={p.name} className="bp-template">
        <h3>{p.name}</h3><p>{p.sources.length?p.sources.length+" 个信源全量":"全池按词匹配"} · {p.terms.length} 个主题词</p>
        <small>{p.terms.slice(0,3).join(" / ")||"全部动态"}</small>
        <div className="th-row"><Button disabled={busy||p.sources.length>200} variant="primary" onClick={()=>save({...p,full_feed:p.sources.length>0})}>直接监测</Button><Button variant="text" onClick={()=>choose(p)}>自定义</Button></div>
      </section>)}</div>
      {!matching.length&&<p>没有匹配的产业，可以输入自己的主题词或网址。</p>}
      <div className="bp-columns">
        <div className="th-stack ti-card ti-card--pad">
          <h2>{editing?"编辑信源包":"自由配置"}</h2>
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
          <Recommendations key={words.join("、")} token={token} terms={words} selected={draft.sources} add={id=>toggle("sources",id)}/>
          <div className="th-row">{(["pool","saved","url"] as const).map((k,i)=><button key={k} type="button" className="ti-chip" aria-pressed={mode===k} onClick={()=>select(k)}>{["公共信源池","已关注信源","添加网址"][i]}</button>)}</div>
          {mode==="url"?<Discover token={token} onlyAddress catalogue={catalogue} following={new Set()} editor onDone={async id=>{
            await refresh();if(id)change({watches:unique([...draft.watches,id])});select("saved");
          }}/>:mode==="saved"?<div className="bp-sources">{personal.length?personal.map(w=><label key={w.id}><input type="checkbox" checked={draft.watches.includes(w.id)} onChange={()=>toggle("watches",w.id)}/>{w.name}</label>):"暂无已关注信源，可先添加网址。"}</div>:<>
            <Input aria-label="筛选公共信源" placeholder="搜索信源、产业或标签" value={filter} onChange={e=>search(e.target.value)}/>
            <div className="bp-sources">{visible.map(s=><label key={s.id}><input type="checkbox" checked={draft.sources.includes(s.id)} onChange={()=>toggle("sources",s.id)}/><span>{s.name}<small>{[...s.industries,...s.topics].slice(0,3).join(" · ")}</small></span></label>)}{!visible.length&&"没有匹配的信源"}</div>
          </>}
        </div>
        <aside className="ti-card ti-card--pad th-stack">
          <div className="th-row"><Icon name="layers"/><h2>{draft.name||"待保存的信源包"}</h2></div>
          <p>{draft.industry||"不限产业"} · {count} 个信源 · {words.length} 个词 · {draft.articles.length} 篇</p>
          <p className="ti-muted">{count?(words.length&&!draft.full_feed?"只推送所选信源中命中任一主题词的动态。":"推送所选信源的全部动态。"):words.length?"在整个公共池持续匹配主题词。":"仅保存选中的新闻。"}加入的新闻可单独保留至撤稿。</p>
          <div className="th-row">{words.map(t=><button className="ti-chip" key={t} onClick={()=>text(words.filter(v=>v!==t).join("、"))}>{t} ×</button>)}</div>
          <div className="bp-selection">{(["sources","watches","articles"] as const).map(k=>draft[k].map(id=><button key={k+id} onClick={()=>toggle(k,id)}>
            <span>{(k==="sources"?sources.find(s=>s.id===id)?.name:k==="watches"?personal.find(w=>w.id===id)?.name:
              [...library.news,...(news?[news]:[])].find(n=>n.id===id)?.title)||"已失效，请移除"}</span> ×</button>))}</div>
          <Button variant="primary" disabled={!canSave||busy} onClick={()=>save({...draft,name:draft.name.trim(),industry:draft.industry?.trim()||null,terms:words},editing)}>{editing?"保存修改":"保存并监测"}</Button>
          {editing&&<Button onClick={()=>choose(empty())}>取消编辑</Button>}
          {!canSave&&<small>请填写包名，选择信源、新闻或主题词。最多 24 个词，每词 80 字。</small>}
          {error&&<p className="bp-error">{error}</p>}
        </aside>
      </div>
    </>}
  </div>;
}

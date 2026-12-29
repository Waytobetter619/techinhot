import {CollectionStatus} from "../features/intelligence/Collections";
import {PackBrief} from "../features/intelligence/PackBrief";
import {Ask} from "../features/intelligence/Ask";
import {Decisions} from "../features/intelligence/Decisions";
import {Atlas} from "../features/intelligence/Atlas";
import {useCallback,useEffect,useState} from "react";
import {Link,Navigate,useSearchParams} from "react-router";
import {AccountPanel} from "../components/shell/Sidebar";
import {sections} from "../components/shell/nav";
import {useTeam} from "../features/intelligence/session";
import {Button,Card,Icon,Input,request,stamp} from "../features/intelligence/ui";
import {PackEditor,type Library} from "../features/intelligence/PackEditor";
import {Quality} from "../features/intelligence/SourceOps";
import {Discover,type Catalogue} from "../features/intelligence/Discover";
import {Journal,type Watch} from "../features/intelligence/Journal";
import {Industry} from "../features/intelligence/Industry";
import {Knowledge} from "../features/intelligence/Knowledge";
import {Overview} from "../features/intelligence/Overview";
import {Reports} from "../features/intelligence/Reports";

type Budget={month:string;monthly_tokens:number;remaining:number;held:number;spent:number};
export type Account={team:string;name:string;role:"reader"|"editor";budget:Budget};

function Workspace({token,initial}:{token:string;initial:Account}) {
  const [params,setParams]=useSearchParams();
  const view=params.get("view"),monitoring=view==="monitor",asking=view==="ask";
  const tab=monitoring?1:Math.max(0,sections.findIndex(([key])=>key===view));
  type Sub="packs"|"discover"|"watches"|"quality";
  const sourceSub:Sub=monitoring?(params.get("page")==="quality"?"quality":"watches"):(params.get("page")==="discover"?"discover":"packs");
  function setSourceSub(page:Sub){
    setParams({view:page==="watches"||page==="quality"?"monitor":"sources",page});
  }
  const [library,setLibrary]=useState<Library>({items:[],news:[]});
  const [search,setSearch]=useState("");
  const [wikiSub,setWikiSub]=useState<"wiki"|"graph"|"atlas">(params.get("page")==="atlas"?"atlas":"wiki");
  const [watches,setWatches]=useState<Watch[]>([]);
  const [catalogue,setCatalogue]=useState<Catalogue>({sources:[],providers:{yuanbao:false,weknora:false}});
  const [status,setStatus]=useState(""),[ready,setReady]=useState(false);
  const editor=initial.role==="editor";
  const refresh=useCallback(async()=>{
    const [c,w,p]=await Promise.allSettled([request<Catalogue>(token,"/pool"),request<Watch[]>(token,"/watches"),request<Library>(token,"/packs")]);
    const failed=[];
    if(c.status==="fulfilled")setCatalogue(c.value);else failed.push("信源池");
    if(w.status==="fulfilled")setWatches(w.value);else failed.push("关注列表");
    if(p.status==="fulfilled")setLibrary(p.value);else failed.push("信源包");
    setReady(true);setStatus(failed.length?failed.join("、")+"读取失败，请刷新重试。":"");
  },[token]);
  useEffect(()=>{if(view==="wiki")setWikiSub(params.get("page")==="graph"?"graph":params.get("page")==="atlas"?"atlas":"wiki");},[params]);
  useEffect(()=>{void refresh();},[refresh]);
  async function change(w:Watch,share:boolean) {
    if(!window.confirm(share?"共享后，团队报告可引用此来源过去及未来的匹配内容。已生成的报告会保留引用。确认共享？":"停止关注并删除该专题的个人笔记及采集历史？"))return;
    try {await request(token,"/watches/"+w.id+(share?"/share":""),share?"POST":"DELETE");await refresh();if(share)setStatus("已加入团队共享信源");}
    catch(e){setStatus((e as Error).message);}
  }
  if(ready&&!status&&!params.has("view")&&!watches.length&&!library.items.length)return <Navigate to="/team?view=sources" replace/>;
  function openSources(sub:"discover"|"watches"="discover"){setSourceSub(sub);setStatus("");}
  return <div className="th-work th-stack">
    <div className="o-mobile wide:hidden"><Link to="/more">更多与设置</Link><AccountPanel/></div>
      {status && <div className="th-hint" role="status">{status} <Button variant="text" onClick={refresh}>刷新</Button></div>}
      {(asking||tab>=2)&&<nav className="journey-nav" aria-label="研判工具">
        {[["ask","知识问答"],["wiki","情报 Wiki"],["ledger","产业台账"],["reports","研究报告"]].map(([id,name])=>
          <Link key={id} to={"/team?view="+id} aria-current={id===view+(params.has("panel")?"&panel="+params.get("panel"):"")?"page":undefined}>{name}</Link>)}
        <details open={params.has("panel")}><summary>更多研判</summary>
          <Link to="/team?view=ledger&panel=projects">项目与复现</Link> · <Link to="/team?view=ledger&panel=market">商业证据</Link> · <Link to="/team?view=ledger&panel=forecast">预测决策</Link>
        </details>
      </nav>}
      {view==="brief"?(ready?<PackBrief editor={editor} key={params.toString()} packs={library.items} token={token}/>:<p>加载中…</p>):asking?<Ask key={params.toString()} packs={library.items} token={token} editor={editor} linked={catalogue.providers?.weknora??false}/> :tab===4 ? <Reports token={token} initial={initial}/> :
        tab===2 ? (["projects","market","forecast"].includes(params.get("panel")??"")?<Decisions token={token} editor={editor}/>:<Industry key={params.get("pack")} token={token} pack={params.get("pack")??""}/>) :
        !ready ? <p aria-busy="true">加载中…</p> :
        tab===0 ? <Overview key={params.get("pack")} token={token} packs={library.items} watches={watches} onRefreshAll={refresh}/> :
        tab===1 ? <>
          <div className="th-row"><h1 className="th-grow">{monitoring?"监测管理":"信源挖掘"}</h1>
            <Link className="ti-link" to={monitoring?"/team?view=sources":"/topics"}>{monitoring?"配置新信源包 →":"从主题索引筛选 →"}</Link></div>
          <div className="ti-segmented bp-tabs" role="group" aria-label="信源与监测视图">
          {!monitoring?<>
            <button type="button" aria-pressed={sourceSub==="packs"} onClick={()=>setSourceSub("packs")}>信源包</button>
            <button type="button" aria-pressed={sourceSub==="discover"} onClick={()=>{setSearch("");setSourceSub("discover");}}>发现信源</button>
          </>:<>
            <button type="button" aria-pressed={sourceSub==="watches"} onClick={()=>setSourceSub("watches")}>我的监测 · {watches.length}</button>
            <button type="button" aria-pressed={sourceSub==="quality"} onClick={()=>setSourceSub("quality")}>采集质量</button></>}

          </div>
          {sourceSub==="packs"?<PackEditor key={params.toString()} token={token} editor={editor} library={library} editId={params.get("edit")} watches={watches}
            catalogue={catalogue} article={params.get("article")??""} topic={(params.get("topic")??"").slice(0,80)}
            refresh={refresh} monitor={id=>setParams({view:"mine",pack:id})}/>:sourceSub==="quality"?<><CollectionStatus token={token}/><Quality token={token} search={q=>{setSearch(q);setSourceSub("discover");}}/></>:sourceSub==="discover"
            ? <Discover initialQuery={search} token={token} catalogue={catalogue} following={new Set(watches.flatMap(w=>w.source_id&&!w.terms?.length&&!w.exclusions?.length?[w.source_id]:[]))} editor={editor} onDone={()=>{void refresh();setSourceSub("watches");}}/>
            : <><div className="th-row"><Link to="/team?view=mine" className="ti-link">查看监测结果 →</Link><Link to="/team?view=ledger" className="ti-link">产业台账</Link></div>{library.items.length>0&&<Card title="我的信源包">{library.items.map(p=><div className="th-row" key={p.id}>
              <Link className="th-grow ti-link" to={"/team?view=mine&pack="+p.id}>{p.name} ↗</Link>
              <span>{p.sources.length+p.watches.length} 个信源 · {p.full_feed?"全部动态":p.terms.length?p.terms.length+" 个筛选词":"全部动态"}</span>
              <Link className="ti-link" to={"/team?view=brief&pack="+p.id}>日报</Link><Link className="ti-link" to={"/team?view=ask&pack="+p.id}>问答</Link>
              {editor&&<Link className="ti-link" to={"/team?view=sources&edit="+p.id}>编辑</Link>}
            </div>)}</Card>}<div className="th-row"><h1 className="th-grow">我的监测</h1>{editor&&<Button variant="primary" icon="plus" onClick={()=>setSourceSub("discover")}>发现信源</Button>}</div>
              {!watches.length&&!library.items.length && <p className="th-hint">还没有关注内容。</p>}
              <div className="th-grid">{watches.map(w=><Card title={w.name} key={w.id}>
                <p>{({topic:"公共池 · 主题匹配",source:"公共池 · 统一更新",address:"个人网址 · 半小时检查"})[w.kind]}</p>
                {(w.kind==="address"||w.terms?.length||w.exclusions?.length) ? <p>包含 · {w.terms?.join("、")||"全部"}　排除 · {w.exclusions?.join("、")||"无"}</p>:null}
                {w.kind==="address" && <><p>{w.failures?"更新失败 "+w.failures+" 次，已安排重试":"最近成功 · "+stamp(w.last_ok)}</p><p>下次检查 · {stamp(w.next_run)}</p></>}
                {editor && <div className="th-row">{w.kind==="address" && <Button onClick={()=>void change(w,true)}>分享给团队</Button>}
                  <Button variant="ghost" onClick={()=>void change(w,false)}>取消关注</Button></div>}
              </Card>)}</div></>}
        </> :
        <>
          <div className="ti-segmented" role="group" aria-label="知识视图">
            <button type="button" aria-pressed={wikiSub==="atlas"} onClick={()=>setParams({view:"wiki",page:"atlas"})}>自动知识页</button>
            <button type="button" aria-pressed={wikiSub==="wiki"} onClick={()=>setParams({view:"wiki"})}>专题档案</button>
            <button type="button" aria-pressed={wikiSub==="graph"} onClick={()=>setParams({view:"wiki",page:"graph"})}>产业图谱</button>
          </div>
          {wikiSub==="atlas"?<Atlas pack={params.get("pack")??""} key={params.toString()} token={token} range={params.get("scope")??"public"} initial={params.get("q")?.slice(0,120)}/> :wikiSub==="graph"
            ? <Knowledge token={token} editor={editor}/>
            : <>{!!library.items.length&&<Card title="信源包档案">{library.items.map(p=><div className="th-row" key={p.id}>
              <Link className="th-grow ti-link" to={"/team?view=mine&pack="+p.id}>{p.name} · v{p.version}</Link>
              <Link className="ti-link" to={"/team?view=brief&pack="+p.id}>按日回看</Link>
              <Link className="ti-link" to={"/team?view=wiki&page=atlas&scope=personal&pack="+p.id}>知识页</Link>
            </div>)}</Card>}{(!!watches.length||!library.items.length)&&<Journal key="wiki" token={token} watches={watches} wiki={true} editor={editor} discover={()=>openSources("discover")} refresh={refresh}/>}</>}
        </>}
  </div>;
}

export default function TeamPage() {
  const {session,checking,login}=useTeam();
  const [params]=useSearchParams();
  const destination=params.has("article")?"将这条资讯加入信源包":params.has("edition")?"核对本期证据":
    ({ask:"知识问答",monitor:"管理监测",brief:"查看包内日报",sources:"配置信源包",mine:"查看个人监测",reports:"团队报告"} as Record<string,string>)[params.get("view")??""]??"情报工作台";
  const [error,setError]=useState(""),[busy,setBusy]=useState(false);
  if(checking)return <p aria-busy="true">正在恢复登录状态…</p>;
  if(session)return <Workspace key={session.token} token={session.token} initial={session.account}/>;
  return <div className="th-work th-gate">
    <Link to="/" className="ti-link">← 浏览公开动态</Link>
    <div className="th-wrap th-welcome"><div className="th-intro">
      <span className="th-kicker"><Icon name="network"/>情报工作台</span>
      <h1>{destination}</h1>

      <div className="th-row">{[["layers","多源订阅"],["history","变化追踪"],["file-text","团队研报"]].map(([icon,title])=><span key={title}><Icon name={icon}/>{title}</span>)}</div></div>
      <section className="ti-card ti-card--raised th-sign th-stack">
        <span className="th-emblem"><Icon name="lock"/></span><h2>登录团队空间</h2>
        <form onSubmit={async e=>{
          e.preventDefault();
          const form=new FormData(e.currentTarget);
          const username=String(form.get("username") ?? "").trim();
          const password=String(form.get("password") ?? "");
          setBusy(true);setError("");
          try {
            const res=await fetch("/api/team/login",{method:"POST",cache:"no-store",credentials:"omit",
              headers:{"content-type":"application/json"},body:JSON.stringify({username,password})});
            const data=await res.json();
            if(!res.ok) throw new Error(data.detail || "账号或密码错误");
            login({token:data.token,account:data.account});
          }catch(err){setError((err as Error).message);}finally{setBusy(false);}
        }}>
          <label>账号<Input required autoComplete="username" name="username" aria-label="账号" placeholder="输入登录账号"/></label>
          <label>密码<Input type="password" required autoComplete="current-password" name="password" aria-label="密码" placeholder="输入登录密码"/></label>
          <Button variant="primary" className="ti-btn--block ti-btn--lg" type="submit" disabled={busy}>进入工作区<Icon name="arrow-right"/></Button>
        </form>
        {error && <p role="alert">{error}</p>}
      </section></div>
  </div>;
}

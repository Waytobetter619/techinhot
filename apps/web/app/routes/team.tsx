import {useCallback,useEffect,useState} from "react";
import {Brand,Button,Card,Icon,Input,request,stamp} from "../features/intelligence/ui";
import {Discover,type Catalogue} from "../features/intelligence/Discover";
import {Journal,type Watch} from "../features/intelligence/Journal";
import {Industry} from "../features/intelligence/Industry";
import {Knowledge} from "../features/intelligence/Knowledge";
import {Reports} from "../features/intelligence/Reports";

type Budget={month:string;monthly_tokens:number;remaining:number;held:number;spent:number};
export type Account={team:string;name:string;role:"reader"|"editor";budget:Budget};

const tabs=[["情报动态","home"],["发现信源","layers"],["我的监测","bell"],["情报 Wiki","network"],["研究报告","file-text"],["产业图谱","network"],["产业台账","layers"]] as const;

function Workspace({token,initial,logout}:{token:string;initial:Account;logout:()=>void}) {
  const [tab,go]=useState(initial.role==="reader"?4:0),[watches,setWatches]=useState<Watch[]>([]);
  const [catalogue,setCatalogue]=useState<Catalogue>({sources:[],providers:{yuanbao:false,weknora:false}});
  const [status,setStatus]=useState(""),[ready,setReady]=useState(false);
  const editor=initial.role==="editor";
  const refresh=useCallback(async()=>{
    try {
      const [c,w]=await Promise.all([request<Catalogue>(token,"/pool"),request<Watch[]>(token,"/watches")]);
      setCatalogue(c);setWatches(w);setReady(true);setStatus("");
    } catch {setStatus("工作台读取失败，请检查成员权限并重试。");}
  },[token]);
  useEffect(()=>{void refresh();},[refresh]);
  async function change(w:Watch,share:boolean) {
    if(!window.confirm(share?"共享后，团队报告可引用此来源过去及未来的匹配内容。已生成的报告会保留引用。确认共享？":"停止关注并删除该专题的个人笔记及采集历史？"))return;
    try {await request(token,"/watches/"+w.id+(share?"/share":""),share?"POST":"DELETE");await refresh();if(share)setStatus("已加入团队共享信源");}
    catch(e){setStatus((e as Error).message);}
  }
  return <div className="ti-app th-work th-screen">
    <header className="th-top"><div className="th-wrap th-row"><a href="/" aria-label="回到首页"><Brand/></a>
      <span className="th-space">{initial.team}</span>
      <div className="th-row th-account"><Icon name="user"/>{initial.name} · {editor?"编辑":"只读"}</div>
      <Button variant="ghost" icon="log-out" onClick={logout}>退出团队</Button></div></header>
    <nav className="th-nav" aria-label="情报工作台"><div className="th-wrap">{tabs.map(([title,icon],i)=>
      <button key={title} aria-current={i===tab?"page":undefined} onClick={()=>{go(i);setStatus("");}}><Icon name={icon}/>{title}</button>)}</div></nav>
    <main className="th-wrap th-main th-stack">
      {status && <div className="th-hint" role="status">{status} <Button variant="text" onClick={refresh}>刷新</Button></div>}
      {tab===6 ? <Industry token={token}/> : tab===5 ? <Knowledge token={token} editor={editor}/> : tab===4 ? <Reports token={token} initial={initial}/> : !ready ? <p aria-busy="true">正在读取个人关注…</p> :
        tab===0||tab===3 ? <Journal key={tab} token={token} watches={watches} wiki={tab===3} editor={editor} discover={()=>go(1)} refresh={refresh}/> :
        tab===1 ? <Discover token={token} catalogue={catalogue} following={new Set(watches.flatMap(w=>w.source_id&&!w.terms?.length&&!w.exclusions?.length?[w.source_id]:[]))} editor={editor} onDone={()=>{void refresh();go(2);}}/> :
        <><div className="th-row"><h1 className="th-grow">我的监测</h1><Button variant="primary" icon="plus" onClick={()=>go(1)}>发现信源</Button></div>
        <p>个人关注和笔记仅自己可见。公共池统一采集，同一来源可由多人订阅。</p>
        {!watches.length && <p className="th-hint">还没有关注内容。</p>}
        <div className="th-grid">{watches.map(w=><Card title={w.name} key={w.id}>
          <p>{({topic:"公共池 · 主题匹配",source:"公共池 · 统一更新",address:"个人网址 · 半小时检查"})[w.kind]}</p>
          {(w.kind==="address"||w.terms?.length||w.exclusions?.length) ? <p>包含 · {w.terms?.join("、")||"全部"}　排除 · {w.exclusions?.join("、")||"无"}</p>:null}
          {w.kind==="address" && <><p>{w.failures?"更新失败 "+w.failures+" 次，已安排重试":"最近成功 · "+stamp(w.last_ok)}</p><p>下次检查 · {stamp(w.next_run)}</p></>}
          {editor && <div className="th-row">{w.kind==="address" && <Button onClick={()=>void change(w,true)}>分享给团队</Button>}
            <Button variant="ghost" onClick={()=>void change(w,false)}>取消关注</Button></div>}
        </Card>)}</div></>}
    </main>
  </div>;
}

export default function TeamPage() {
  const [session,setSession]=useState<{token:string;account:Account}|null>(null),[error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  if(session) return <Workspace token={session.token} initial={session.account} logout={()=>{setSession(null);setError("");}}/>;
  return <main className="ti-app th-work th-gate">
    <header className="th-wrap th-row"><a href="/" className="th-grow"><Brand/></a><a className="ti-link" href="/">浏览公开动态 <Icon name="arrow-right"/></a></header>
    <div className="th-wrap th-welcome"><div className="th-intro">
      <span className="th-kicker"><Icon name="network"/>产业情报工作台</span>
      <h1>追踪产业变化<br/><span>让判断有据可查</span></h1>
      <p>关注一个方向，或贴上一个网址。持续收集动态，把每次变化整理成有出处的专题档案。</p>
      <div className="th-row">{[["layers","多源订阅"],["history","变化追踪"],["file-text","团队研报"]].map(([icon,title])=><span key={title}><Icon name={icon}/>{title}</span>)}</div></div>
      <section className="ti-card ti-card--raised th-sign th-stack">
        <span className="th-emblem"><Icon name="lock"/></span><h2>进入团队空间</h2>
        <form onSubmit={async e=>{
          e.preventDefault();const token=String(new FormData(e.currentTarget).get("token") ?? "").trim();
          setBusy(true);try {setSession({token,account:await request<Account>(token,"")});}catch(e){setError((e as Error).message);}finally{setBusy(false);}
        }}><label>成员凭据<Input type="password" autoComplete="off" name="token" required aria-label="成员凭据" placeholder="输入团队管理员签发的凭据"/></label>
          <Button variant="primary" className="ti-btn--block ti-btn--lg" type="submit" disabled={busy}>进入工作区<Icon name="arrow-right"/></Button></form>
        {error && <p role="alert">{error}</p>}
        <p className="ti-muted"><Icon name="shield"/> 本页不保存凭据，刷新后需重新登录。</p>
      </section></div>
  </main>;
}

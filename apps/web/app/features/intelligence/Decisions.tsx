import {useEffect,useState,type FormEvent} from "react";
import {Link,useSearchParams} from "react-router";
import {Button,Card,Input,stamp,request} from "./ui";

type Project={repo:string;paper:string;sha:string;title:string;proof:string};
type Lab={repo:string;commit:string;file:string;passed:boolean;sha256:string;runner:string;isolation:string;
  python:string;torch:string;machine:string;medianMs:number;maximum:{normal:number;tangent:number;residual:number};
  trials:{seed:number;groups:number;normal:number;tangent:number;residual:number;before:number;elapsedMs:number}[]};
type Deal={fingerprint:string;version:string;stage:string;status:string;quote:string;source:string;url:string;at:string;
  amounts:string[];parties:string[];provenance:string;decision:string;buyer:string;seller:string;reference:string;expired:boolean};
type Forecast={useRecent:boolean;probability:number|null;baseline:number|null;n:number;observed:number;score:number|null;baselineScore:number|null;
  signalDays:number;start:string;tests:{at:string;actual:number;probability:number}[];evidence:{at:string;url:string;title:string}[]};
type Case={id:string;subject:string;kind:string;note:string;estimate:{probability:number;choice:string;days:number;rival:null|{explanation:string;probability:number}};
  assumptions:Scenario;due_at:string;closed_at:string|null;outcome:null|{event:number;loss:number;rivalLoss:number|null;actual:number;note:string}};
type Data={projects:Project[];experiment:Lab|null;forecast:Forecast;items:Deal[];total:number;cases:Case[];
  orders:{buyer:string;seller:string;stage:string;ref:string;url:string}[]};
const percent=(n:number|null)=>n===null?"样本不足":(100*n).toFixed(1)+"%";
const labels={build:"自研成本",buy:"采购成本",partner:"合作成本",wait:"暂缓成本",benefit:"月收益",months:"月数"};
type Scenario=Record<keyof typeof labels,number>;
const options=["自研","采购","合作","暂缓"];
const defaults:Scenario={build:NaN,buy:NaN,partner:NaN,wait:NaN,benefit:NaN,months:12};
function net(a:Scenario,i:number,factor=1){
  return (i===3?0:a.months*a.benefit*factor)-[a.build,a.buy,a.partner,a.wait][i]!;
}
function ProjectBook({projects,lab}:{projects:Project[];lab:Lab|null}){
  const [q,set]=useState("");
  const rows=projects.filter(p=>[p.repo,p.paper,p.title].join(" ").toLowerCase().includes(q.trim().toLowerCase()));
  return <>
    <Card title={"研究项目目录 · "+projects.length+" 组"}>
      <Input aria-label="查找研究项目" placeholder="输入论文标题、编号或仓库名" value={q} onChange={e=>set(e.target.value)}/>
      <small>论文列出代码不代表媒体报道的产品使用了该代码。当前仓库提交也不能证明报道当时的仓库状态。</small>
      {rows.map(r=><article key={r.repo+r.paper}>
        <a className="ti-link" href={"https://arxiv.org/abs/"+r.paper} target="_blank" rel="noreferrer">{r.title} ↗</a>
        <div className="th-row"><span>{r.paper} · {r.proof}</span>
          <a href={"https://github.com/"+r.repo+(r.sha?"/tree/"+r.sha:"")} target="_blank" rel="noreferrer">{r.repo} {r.sha.slice(0,8)} ↗</a>
          <Link to={"/team?view=wiki&page=atlas&q="+encodeURIComponent(r.paper)}>查看知识页</Link>
        </div>
      </article>)}
      {!rows.length&&<p>没有匹配的研究项目。</p>}
    </Card>
    {lab&&rows.some(p=>p.repo===lab.repo)&&<details><summary>查看相关项目的部件实验</summary>
    <Card title="算法复现实验">
      {lab?<><div className="th-row"><b>{lab.repo} · 预算约束算法</b>
        <span className="ti-tag ti-tag--brand">{lab.passed?"部件验证通过":"未通过"}</span>
        <a className="ti-link" target="_blank" rel="noreferrer" href={"https://github.com/"+lab.repo+"/blob/"+lab.commit+"/"+lab.file}>作者代码 {lab.commit.slice(0,8)} ↗</a></div>
        <div className="decision-kpis">
          <div>独立对照<b>{lab.trials.length} 组</b></div>
          <div>最大预算误差<b>{lab.maximum.residual.toExponential(2)}</b></div>
          <div>最大梯度误差<b>{lab.maximum.normal.toExponential(2)}</b></div>
        </div>
        <p>用真实每日资讯篇数作为权重，验证手推梯度、切向投影和预算回归。只测试数值算法，未复测模型精度、速度或显存。</p>
        <details><summary>实验条件与逐次误差</summary>
          <p>{lab.isolation} · {lab.machine} · Python {lab.python} · PyTorch {lab.torch} · CPU 双精度</p>
          <p>文件 SHA-256 · {lab.sha256}</p><p>实验脚本 SHA-256 · {lab.runner}</p>
          <p>最大投影残差 {lab.maximum.tangent.toExponential(2)} · 部件运行中位耗时 {lab.medianMs.toFixed(3)} ms</p>
          {lab.trials.map(t=><p key={t.seed+"-"+t.groups}>种子 {t.seed} · {t.groups} 组 · 预算误差 {t.before.toFixed(2)} → {t.residual.toExponential(2)} · 梯度误差 {t.normal.toExponential(2)}</p>)}
        </details></>:<p>暂无与当前可见项目版本匹配的实验记录。</p>}
    </Card>
    </details>}
  </>;
}

export function Decisions({token,editor}:{token:string;editor:boolean}){
  const [params]=useSearchParams(),panel=params.get("panel");
  const [q,search]=useState(params.get("q")?.slice(0,90)??""),[kind,select]=useState("商业动态"),[days,setDays]=useState(1);
  const [tick,reload]=useState(0),[offset,page]=useState(0),[data,set]=useState<Data>();
  const [status,say]=useState(""),[busy,lock]=useState(false),[a,edit]=useState<Scenario>(defaults);
  useEffect(()=>{
    let active=true;
    set(undefined);
    const timer=setTimeout(()=>{
      const args=new URLSearchParams({q,kind,days:String(days),offset:String(offset)});
      request<Data>(token,"/decisions?"+args).then(d=>{if(active)set(d);})
        .catch(e=>{if(active)say(e.message);});
    },240);
    return ()=>{active=false;clearTimeout(timer);};
  },[token,q,kind,days,tick,offset]);
  async function save(path:string,body:object){
    if(busy)return;
    lock(true);say("");
    try{await request(token,"/decisions"+path,"POST",body);say("已保存到当前团队。");reload(n=>n+1);}
    catch(e){say((e as Error).message);}finally{lock(false);}
  }
  function review(e:FormEvent<HTMLFormElement>,d:Deal){
    e.preventDefault();
    void save("/review",{fingerprint:d.fingerprint,version:d.version,...Object.fromEntries(new FormData(e.currentTarget))});
  }
  const f=data?.forecast;
  return <div className="th-stack decision-book">
    <div className="th-row"><h1 className="th-grow">项目与决策</h1><Link className="ti-link" to="/team?view=ledger">返回产业台账</Link></div>
    {panel!=="projects"&&<Input aria-label="筛选商业与预测材料" value={q} placeholder="企业、产品、技术或关键词，留空查看全部" maxLength={90} onChange={e=>{search(e.target.value);page(0);}}/>}
    {status&&<p role="status">{status}</p>}
    {!data||!f?<p aria-busy="true">读取已公开证据…</p>:panel==="projects"?<ProjectBook projects={data.projects} lab={data.experiment}/>:panel==="market"?<>
      <Card title={"商业化证据 · "+data.total+" 条"}>
        <p>按标题与摘要提取，金额只作原文线索。营收、采购意向、签约与实际收款分别核对。请勿把不同报道的金额直接相加。</p>
        {data.orders.map(o=><p key={JSON.stringify(o)}><a className="ti-link" href={o.url} target="_blank" rel="noreferrer">{o.buyer} → {o.seller} · {o.ref} · {o.stage} ↗</a></p>)}
        {!data.orders.length&&<p className="th-hint">暂时没有买卖双方和凭据齐全的已核对记录。</p>}
        {data.items.map(d=><article key={d.fingerprint} className="th-stack">
          <div className="th-row"><b>{d.stage}</b><span className="ti-tag ti-tag--brand">{d.status}</span>
            <span>{d.expired?"超过 180 天 · ":""}{d.decision==="confirmed"?"团队已核对":d.decision==="excluded"?"团队已排除":"待核对"}</span></div>
          <a className="ti-link" href={d.url} target="_blank" rel="noreferrer">{d.quote} ↗</a>
          <small>{stamp(d.at)} · {d.source} · {d.provenance}</small>
          <p>提及主体 · {d.parties.join("、")||"需核对"}　金额 · {d.amounts.join("、")||"未识别"}</p>
          {editor?<details><summary>核对交易主体与凭据</summary>
            <form className="th-stack" onSubmit={e=>review(e,d)}>
              <Input name="buyer" defaultValue={d.buyer} placeholder="买方" maxLength={120}/>
              <Input name="seller" defaultValue={d.seller} placeholder="卖方" maxLength={120}/>
              <Input name="reference" defaultValue={d.reference} placeholder="合同编号或公开依据，同一交易使用相同编号" maxLength={180}/>
              <select className="ti-input" name="decision" defaultValue={d.decision}><option value="pending">待核对</option><option value="confirmed">已核对原文</option><option value="excluded">排除</option></select>
              <button disabled={busy} className="ti-btn ti-btn--primary">保存核对</button>
            </form></details>:<p>{[d.buyer,d.seller,d.reference].filter(Boolean).join(" · ")}</p>}
        </article>)}
        <div className="th-row"><Button disabled={!offset} onClick={()=>page(offset-25)}>上一页</Button>
          <Button disabled={offset+25>=data.total} onClick={()=>page(offset+25)}>下一页</Button></div>
      </Card>
    </>:<>
      <Card title="未来是否会出现新的相关报道？">
        <div className="th-row">
          <select aria-label="预测对象" className="ti-input" value={kind} onChange={e=>select(e.target.value)}>
            {["商业动态","技术研发","产品发布","全部报道"].map(s=><option key={s}>{s}</option>)}</select>
          <select aria-label="观察窗口" className="ti-input" value={days} onChange={e=>setDays(+e.target.value)}>
            {[1,3,7,30].map(n=><option key={n} value={n}>未来 {n} 天</option>)}</select>
        </div>
        <div className="decision-kpis">
          <div>至少一篇相关报道<b>{percent(f.probability)}</b></div>
          <div>历史窗口<b>{f.n}</b></div>
          <div>匹配材料<b>{f.observed} 篇</b></div>
        </div>
        <p>{f.probability===null?"未满三个完整窗口或缺少信号，暂不预测。":f.useRecent?"采用近期加权估计。":"采用历史基线，近期加权估计尚未显示稳定优势。"} 数据自 {stamp(f.start)} 起，预测公开材料进入系统的机会，不能推断成交率或投资回报。</p>
        <details><summary>滚动回测 · {f.tests.length} 个窗口</summary>
          <p>布里尔分数越低越好。近期加权 {f.score?.toFixed(3)??"—"} · 基线 {f.baselineScore?.toFixed(3)??"—"}。采集量变化也可能引起信号增加。</p>
          {f.tests.map(t=><p key={t.at}>{stamp(t.at)} · 加权预测 {percent(t.probability)} · 实际{t.actual?"有":"无"}匹配报道</p>)}
        </details>
        {f.evidence.map(d=><a key={d.url+d.at} className="ti-link" href={d.url} target="_blank" rel="noreferrer">{stamp(d.at)}　{d.title} ↗</a>)}
      </Card>
      <Card title="方案成本与决策留档">
        <p>填写同一期间的总成本、预计月收益和期限。下方按收益的 70%、100%、130% 比较净收益，暂缓按零收益计算。单位为万元。</p>
        <form className="th-stack" onSubmit={e=>{
          e.preventDefault();const fields=new FormData(e.currentTarget);
          const explanation=String(fields.get("rival")??"").trim(),rate=String(fields.get("rate")??"");
          if(!!explanation!==!!rate){say("请同时填写竞争假设与概率，或同时留空。");return;}
          void save("",{q,kind,days,rival:explanation?{explanation,probability:Number(rate)/100}:undefined,assumptions:a,note:fields.get("note"),choice:fields.get("choice")});
        }}>
          <div className="decision-kpis">{(Object.keys(labels) as (keyof Scenario)[]).map(k=>
            <label key={k}>{labels[k]}<Input type="number" min={k==="months"?1:0} max={k==="months"?120:1e10} required step={k==="months"?1:"any"}
              value={Number.isFinite(a[k])?a[k]:""} onChange={e=>edit({...a,[k]:e.target.valueAsNumber})}/></label>)}</div>
          {Object.values(a).every(Number.isFinite)&&options.map((name,i)=><p key={name}>{name}　{[.7,1,1.3].map(v=>net(a,i,v).toLocaleString("zh-CN",{maximumFractionDigits:2})).join("　/　")}</p>)}
          {editor&&<><select className="ti-input" name="choice" aria-label="拟选方案">{options.map(o=><option key={o}>{o}</option>)}</select>
            <Input name="note" minLength={2} maxLength={500} required placeholder="记录判断与复核条件"/>
            <Input name="rival" minLength={2} maxLength={500} placeholder="竞争假设（可选），例如近期报道集中于单次发布，热度将回落"/>
            <Input name="rate" type="number" min={0} max={100} step="any" placeholder="按竞争假设，同期出现报道的概率（0–100%）"/>
            <button disabled={busy||f.probability===null||!Object.values(a).every(Number.isFinite)} className="ti-btn ti-btn--primary">锁定预测与方案</button></>}
        </form>
      </Card>
      <Card title="团队决策记录">
        {!data.cases.length&&<p>尚无记录。锁定后保留当时的估计和成本假设，观察期结束后可复盘。</p>}
        {data.cases.map(c=><article className="th-stack" key={c.id}>
          <b>{c.subject||"全站"} · {c.kind} · {c.estimate.choice} · {percent(c.estimate.probability)}</b>
          <p>{c.note}</p><small>观察截至 {stamp(c.due_at)} · 基准净收益 {net(c.assumptions,options.indexOf(c.estimate.choice)).toFixed(2)} 万元</small>
          {c.estimate.rival&&<p>竞争假设 · {c.estimate.rival.explanation} · {percent(c.estimate.rival.probability)}
            {c.outcome?.rivalLoss!=null?" · 评分 "+c.outcome.rivalLoss.toFixed(3):""}</p>}
          {c.outcome?<p>期间{c.outcome.event?"有":"无"}相关报道 · 评分 {c.outcome.loss.toFixed(3)} · 实际净收益 {c.outcome.actual} 万元 · {c.outcome.note}</p>
            :editor&&Date.parse(c.due_at)<=Date.now()?<form className="th-stack" onSubmit={e=>{
              e.preventDefault();const v=new FormData(e.currentTarget);
              void save("/"+c.id+"/close",{actual:Number(v.get("actual")),note:v.get("note")});
            }}><Input name="actual" placeholder="实际净收益（万元）" required type="number" step="any"/>
              <Input name="note" placeholder="复盘说明" minLength={2} required/><button disabled={busy} className="ti-btn ti-btn--primary">核对窗口并复盘</button></form>:null}
        </article>)}
      </Card>
    </>}
  </div>;
}

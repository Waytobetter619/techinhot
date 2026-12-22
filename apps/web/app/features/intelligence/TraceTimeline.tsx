import type {ReactNode} from "react";
export type Finding={key:string;title:string;url:string;source:string;at:string;hints:string[];reason:string;quote:string;
  stage:"mention"|"artifact"|"pilot"|"deployed"|"paid";relation:"project"|"method"|"candidate";decision:"pending"|"accepted"|"rejected"};
type Project={
  quality:{level:string;count:number;sha:string;license:string|null;readme:string|null;checks:{name:string;path:string|null;url:string|null}[]};
  scanned:number;shortlisted:number;assisted:boolean;model:string|null;revision:string;auto:boolean;findings:Finding[];
  commercial:{inferred:string;reviewed:string;sources:number;gap:string};
};
export type Chain={
  project?:Project;
  paper:string;repo:string;origin:string;reason:string;assessment:string;gap:number;alert:boolean;
  versionDate:string|null;checkedAt:string;commits:number|null;baseline:number|null;
  evidence:{channel:string;title:string;reference:string;at:string;url:string}[];
};

export function TraceTimeline({chain:c,actions}:{chain:Chain;actions?:(f:Finding)=>ReactNode}){
  return <div className="bp-result">
    <div className="th-row"><h3 className="th-grow">{c.repo}</h3><b>{c.alert?"已有活跃度预警":"三渠道证据"} · 提交早于报道 {c.gap} 天</b></div>
    <div>{c.assessment}</div>
    <p>{c.reason} {c.alert&&"触发时近 7 天提交 "+c.commits+" 次，此前 28 天共 "+c.baseline+" 次。"}提交本身不能证明复现成功、产品发布或商业落地。</p>
    <ol className="th-stack">
      {c.evidence.map(e=><li key={e.channel}>
        <div className="th-row"><b>{e.channel}</b><small>{e.at.slice(0,10)} · {e.channel==="arXiv"?"首次提交 · ":""}{e.channel==="GitHub"?e.reference.slice(0,12):e.reference}</small></div>
        <a className="ti-link text-accent" href={e.url} target="_blank" rel="noreferrer">{e.title} ↗</a>
      </li>)}
    </ol>
    <small>{c.versionDate&&"论文引用版本日期 "+c.versionDate+" · "}{c.alert?"预警记录":"核验记录"} {c.checkedAt.slice(0,10)} · UTC</small>
    {c.project&&<Assessment data={c.project} actions={actions}/>}
  </div>;
}

function Assessment({data:p,actions}:{data:Project;actions?: (f:Finding)=>ReactNode}){
  const q=p.quality,m=p.commercial;
  return <div className="trace-assessment">
    <div className="trace-columns">
      <section><b>复现准备 · {q.count}/{q.checks.length} 项有依据</b>
        <p>{q.level}。静态核查，未执行代码或复测论文指标。</p>
        <details><summary>查看固定版本 {q.sha.slice(0,8)} 的检查项</summary>
          {q.checks.map(i=><div key={i.name}>{i.name} · {i.url?<a className="ti-link text-accent" href={i.url} target="_blank" rel="noreferrer">{i.path} ↗</a>:"未检出"}</div>)}
          {q.license&&<a className="ti-link text-accent" href={q.license} target="_blank" rel="noreferrer">查看许可原文 ↗</a>}
        </details>
      </section>
      <section><b>商业化判断 · {m.inferred}</b><p>{m.reviewed}。{m.gap}。</p>
        <small>最高阶段涉及 {m.sources} 个报道域名，转载不代表独立验证。</small>
      </section>
    </div>
    <details><summary>无直接链接的相关资讯 · {p.findings.length} 条</summary>
      <p>{p.assisted?"模型辅助核对":"本地召回，未完成模型核对"} · {p.revision.slice(0,10)} · 近 180 天检查 {p.scanned} 篇，初筛 {p.shortlisted} 篇。语义关联不计入预警。</p>
      {p.findings.map(f=><section key={f.key}>
        <small>{f.at.slice(0,10)} · {f.source} · {({project:"项目相关",method:"同类技术",candidate:"候选"})[f.relation]} · {({mention:"提及",artifact:"产物",pilot:"试点",deployed:"部署",paid:"付费"})[f.stage]} · {({pending:"待核验",accepted:"已核验",rejected:"已排除"})[f.decision]}</small>
        <div><a className="ti-link text-accent" href={f.url} target="_blank" rel="noreferrer">{f.title} ↗</a></div>
        {f.quote&&<blockquote>{f.quote}</blockquote>}
        {f.reason&&<p>{f.reason}</p>}
        {!!f.hints.length&&<p>相关概念 · {f.hints.join("、")}</p>}
        {actions?.(f)}
      </section>)}
    </details>
  </div>;
}

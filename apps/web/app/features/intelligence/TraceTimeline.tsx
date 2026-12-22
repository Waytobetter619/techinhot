export type Chain={
  paper:string;repo:string;origin:string;reason:string;assessment:string;gap:number;alert:boolean;
  versionDate:string|null;checkedAt:string;commits:number|null;baseline:number|null;
  evidence:{channel:string;title:string;reference:string;at:string;url:string}[];
};

export function TraceTimeline({chain:c}:{chain:Chain}){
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
  </div>;
}

import { traceEvidence } from "./traces.ts";
import { sql } from "../db.ts";
import { latestHotRanking } from "../publication/hot.ts";
import { webAddress, type Evidence } from "./techin.ts";

export async function readRadar() {
  const [ranking, signals] = await Promise.all([latestHotRanking(),sql`
    SELECT repo,topic,at,origin FROM (
      SELECT repo, repo AS topic, detected_at AS at, 'paper/' || paper_id AS origin FROM paper_github_alerts
      UNION ALL SELECT repo,project_term,detected_at,'patent/' || application FROM patent_signal_alerts
      UNION ALL SELECT repo,project_term,detected_at,'official/' || fingerprint FROM official_signal_alerts
    ) r ORDER BY at DESC, repo, origin LIMIT 40`]);
  return { hot:(ranking?.entries ?? []).slice(0,40).map(e=>({topic:e.title,at:e.latestAt,origin:"story/"+e.storyPublicId,sourceCount:e.sourceCount})),signals };
}

export async function originalEvidence(origin:string,repo?:string):Promise<Evidence[]> {
  const slash=origin.indexOf("/");
  const kind=origin.slice(0,slash), id=origin.slice(slash+1);
  if (kind==="story") {
    const entry=(await latestHotRanking())?.entries.find(e=>e.storyPublicId===id);
    return entry && entry.representativeUrl ? [{channel:"热点事件",title:entry.title,at:entry.latestAt,reference:entry.representativeSource ?? id,url:webAddress(entry.representativeUrl)}] : [];
  }
  if (!repo) return [];
  if(kind==="trace")return traceEvidence(id,repo);
  if (kind==="official") {
    const [r]=await sql`SELECT channels FROM official_signal_alerts WHERE repo=${repo} AND fingerprint=${id}`;
    return (r?.channels ?? []).map((c:{latest:Evidence})=>c.latest);
  }
  const [row]=kind==="paper" ? await sql`SELECT *,NULL::text AS publication,NULL::text AS patent_date,NULL::text AS patent_title FROM paper_github_alerts WHERE repo=${repo} AND paper_id=${id}`
    : await sql`SELECT *,to_char(patent_date,'YYYY-MM-DD') AS day FROM patent_signal_alerts WHERE repo=${repo} AND application=${id}`;
  if (!row) return [];
  const items:Evidence[]=[];
  if (row.publication) items.push({channel:"专利",title:row.patent_title,at:row.day,reference:row.publication,url:"https://patents.google.com/patent/"+row.publication});
  if (row.paper_id) items.push({channel:"arXiv",title:row.paper_title,at:row.paper_at.toISOString(),reference:row.paper_id,url:"https://arxiv.org/abs/"+row.paper_id});
  if (row.commit_sha) items.push({channel:"GitHub",title:repo+" 提交 "+row.commit_sha.slice(0,7),at:row.commit_at.toISOString(),reference:row.commit_sha,url:"https://github.com/"+repo+"/commit/"+row.commit_sha});
  return items;
}

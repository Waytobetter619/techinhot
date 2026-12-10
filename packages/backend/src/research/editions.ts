import { randomUUID } from "node:crypto";
import { sql } from "../db.ts";
import { listReports, loadReport, type ReportKind } from "../publication/reports.ts";
import { webAddress, type Evidence } from "./techin.ts";

const labels={daily:"日报",weekly:"周报",monthly:"月报"} as const;
export async function listEditions() {
  const kinds=Object.keys(labels) as ReportKind[];
  return (await Promise.all(kinds.map(async kind=>(await listReports(kind,12)).map(r=>({
    kind,key:r.key,title:r.title || r.key,label:labels[kind]
  }))))).flat();
}

export async function copyEdition(kind:ReportKind,key:string,author:string,team:string|null=null) {
  const issue=await loadReport(kind,key);
  if (!issue) return null;
  const snapshot=[...(team ? [team] : []),kind,key,issue.generatedAt].join("/");
  const title=labels[kind]+" · "+key+" · "+issue.title;
  const evidence:Evidence[]=[];
  const seen=new Map<string,number>();
  const lines=[title,issue.overview,issue.lead?.leadParagraph].filter(Boolean);
  for (const section of [{label:"要点",items:issue.highlights,summary:null},...issue.sections,{label:"快讯",items:issue.flashes,summary:null}]) {
    const items=section.items.filter(item=>item.available);
    if (!items.length) continue;
    lines.push("## "+section.label,section.summary ?? "");
    for (const item of items) {
      const ref=item.itemId || item.sourceUrl || item.title;
      let position=seen.get(ref);
      if (!position) {
        position=evidence.push({channel:item.sourceName,title:item.title,at:item.publishedAt ?? "",reference:ref,url:webAddress(item.sourceUrl)});
        seen.set(ref,position);
      }
      lines.push(item.title+" ["+position+"]",item.summary ?? "");
    }
  }
  const coverage=[{channel:labels[kind],status:"ok",count:evidence.length}];
  return sql.begin(async tx=>{
    const id=randomUUID();
    const insert=await tx`INSERT INTO research_reports(id,team_id,topic,created_by,created_at,evidence,coverage,edition_snapshot)
      VALUES(${id},${team},${title},${author},now(),${tx.json(evidence as never)},${tx.json(coverage)},${snapshot})
      ON CONFLICT(edition_snapshot) DO NOTHING RETURNING id`;
    if (!insert.length) {
      const [prior]=await tx`SELECT id FROM research_reports WHERE edition_snapshot=${snapshot} AND team_id IS NOT DISTINCT FROM ${team}::uuid`;
      return {id:prior.id};
    }
    await tx`INSERT INTO research_revisions(report_id,version,body,note,author) VALUES(${id},1,${lines.join("\n\n")},${"刊物生成于 "+issue.generatedAt},${author})`;
    return {id};
  });
}

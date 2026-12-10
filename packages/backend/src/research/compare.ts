import {randomUUID} from "node:crypto";
import {sql} from "../db.ts";
import {webAddress,type Evidence} from "./techin.ts";

type Source={id:string;topic:string;version:number;evidence:Evidence[];coverage:{channel:string;status:string;count:number}[]};
export async function compareReports(left:string,right:string,actor:string) {
  if (left===right) throw Object.assign(new Error("请选择两个不同的专题"),{statusCode:400});
  return sql.begin(async tx=>{
    const rows=await tx<Source[]>`SELECT r.id,r.topic,r.evidence,r.coverage,max(v.version) AS version
      FROM research_reports r JOIN research_revisions v ON r.id=v.report_id WHERE r.id IN (${left},${right}) AND (r.edition_snapshot IS NULL OR r.edition_snapshot NOT LIKE 'compare/%') GROUP BY r.id`;
    const a=rows.find(r=>r.id===left),b=rows.find(r=>r.id===right);
    if (!a || !b) return null;
    const key=["compare",a.id,a.version,b.id,b.version].join("/");
    const id=randomUUID(), title=a.topic+" 与 "+b.topic+" · 技术对比";
    const evidence:Evidence[]=[],coverage:Source["coverage"]=[];
    const lines=["# "+title,"按两个专题保存时的证据对比。渠道缺数时保留覆盖状态。"];
    for (const r of [a,b]) {
      lines.push("## "+r.topic+" · v"+r.version,"研究来源 "+r.id);
      for (const c of r.coverage) {
        coverage.push({...c,channel:(r.id===left ? "A" : "B")+" · "+r.topic+" · "+c.channel});
        lines.push(c.channel+" · "+(c.status==="unavailable"?"未取得数据":c.count+" 条"+(c.status==="limited"?"（限量）":"")));
      }
      for (const item of r.evidence) {
        const n=evidence.push(item);
        lines.push(item.at.slice(0,10)+" · "+item.title+" ["+n+"]");
      }
    }
    const originals=new Set(a.evidence.flatMap(e=>webAddress(e.url ?? "") ?? []));
    const shared=new Set(b.evidence.flatMap(e=>e.url && originals.has(e.url)?[e.url]:[]));
    lines.push("## 共同出处",...(shared.size?[...shared]:["两个专题当前保存的证据中没有相同的原文链接。"]));
    const inserted=await tx`INSERT INTO research_reports(id,topic,created_by,created_at,evidence,coverage,edition_snapshot)
      VALUES(${id},${title},${actor},now(),${tx.json(evidence as never)},${tx.json(coverage)},${key})
      ON CONFLICT(edition_snapshot) DO NOTHING RETURNING id`;
    if (!inserted.length) {
      const [existing]=await tx`SELECT id FROM research_reports WHERE edition_snapshot=${key}`;
      return {id:existing.id};
    }
    await tx`INSERT INTO research_revisions(report_id,version,body,author) VALUES(${id},1,${lines.join("\n")},${actor})`;
    return {id};
  });
}

export async function relatedEvidence(field:string,value:string) {
  // Match both the provider's relation type and the full value. Results are
  // evidence records, so two equal inventor names remain separate mentions.
  return sql`SELECT r.id,r.topic,item->>'title' AS title,item->>'at' AS at,item->>'reference' AS reference,item->>'url' AS url
    FROM research_reports r CROSS JOIN LATERAL jsonb_array_elements(r.evidence) item
    WHERE r.edition_snapshot IS NULL AND r.evidence @> ${JSON.stringify([{relations:[{field,value}]}])}::text::jsonb
      AND item->'relations' @> ${JSON.stringify([{field,value}])}::text::jsonb
    ORDER BY item->>'at' DESC,r.id,item->>'reference' LIMIT 100`;
}

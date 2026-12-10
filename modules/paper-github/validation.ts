import {z} from "zod";
import {sql} from "@aihot/backend/db";
import {repoPattern} from "@aihot/backend/research/public-signals";

const examples=z.array(z.object({repo:z.string().regex(repoPattern).transform(s=>s.toLowerCase()),
  start:z.iso.datetime(),end:z.iso.datetime(),expected:z.boolean(),basis:z.string().trim().min(1)
})).min(1).max(10000);

// Reviewers select positive and negative windows independently of the alert
// table. Disjoint windows keep a single alert from earning duplicate credit.
export async function validateWindows(input:unknown,now=new Date()) {
  const cases=examples.parse(input).sort((a,b)=>a.repo.localeCompare(b.repo)||Date.parse(a.start)-Date.parse(b.start));
  for (const [i,c] of cases.entries()) {
    const prev=cases[i-1];
    if (Date.parse(c.start)>=Date.parse(c.end) || Date.parse(c.end)>+now ||
        (prev?.repo===c.repo && Date.parse(prev.end)>Date.parse(c.start)))
      throw new Error("标注窗口须已结束、起点早于终点且同一仓库的窗口互不重叠");
  }
  const rows=await sql`WITH windows AS (
    SELECT * FROM jsonb_to_recordset(${JSON.stringify(cases)}::text::jsonb)
      AS w(repo text,start timestamptz,"end" timestamptz,expected boolean,basis text)
  ) SELECT w.repo,w.start,w."end",w.expected,w.basis,(
    EXISTS(SELECT 1 FROM paper_github_alerts a WHERE a.repo=w.repo AND a.detected_at>=w.start AND a.detected_at<w."end") OR
    EXISTS(SELECT 1 FROM patent_signal_alerts a WHERE a.repo=w.repo AND a.detected_at>=w.start AND a.detected_at<w."end") OR
    EXISTS(SELECT 1 FROM official_signal_alerts a WHERE a.repo=w.repo AND a.detected_at>=w.start AND a.detected_at<w."end")
  ) AS predicted FROM windows w ORDER BY w.repo,w.start`;
  let tp=0,fp=0,tn=0,fn=0;
  for (const r of rows) {
    if (r.expected) { if (r.predicted) tp++; else fn++; }
    else if (r.predicted) fp++; else tn++;
  }
  return {windows:rows.length,tp,fp,tn,fn,precision:tp+fp?tp/(tp+fp):null,
    recall:tp+fn?tp/(tp+fn):null,falsePositiveRate:fp+tn?fp/(fp+tn):null,
    disagreements:rows.filter(r=>r.expected!==r.predicted)};
}

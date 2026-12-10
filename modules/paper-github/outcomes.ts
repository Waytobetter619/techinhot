import { sql } from "@aihot/backend/db";
import { techinTimeline, mentionsTopic, type ChannelResult } from "@aihot/backend/research/techin";
import { patentProjects } from "./patents.ts";

const DAY=86400000;
export function matchOutcome(topic:string,detected:Date,horizon:number,replies:ChannelResult[]) {
  const end=+detected+horizon*DAY;
  // Techin dates have day precision. A same-day announcement may precede the alert.
  const events=replies.flatMap(c=>c.evidence).filter(e=>e.url && mentionsTopic(e.title,topic) &&
    e.at > detected.toISOString().slice(0,10) && e.at <= new Date(end).toISOString().slice(0,10)).sort((a,b)=>a.at.localeCompare(b.at));
  const complete=replies.length===2 && replies.every(c=>c.status==="ok");
  const first=events[0];
  return {status:complete ? first ? "matched" : "no_match" : "incomplete", next:first ?? null,
    lead:complete && first ? (Date.parse(first.at)-Date.parse(detected.toISOString().slice(0,10)))/3600000 : null};
}

export async function evaluateOutcomes(now=new Date(),read=techinTimeline) {
  if (!process.env.TECHIN_MCP_API_KEY || !process.env.TECHIN_MCP_URL) return;
  const projects=patentProjects();
  const pending=await sql`
    WITH alerts AS (
      SELECT repo,'paper/' || paper_id AS key, NULL::text AS term,detected_at FROM paper_github_alerts
      UNION ALL SELECT repo,'patent/' || application,project_term,detected_at FROM patent_signal_alerts
      UNION ALL SELECT repo,'official/' || fingerprint,project_term,detected_at FROM official_signal_alerts
    ) SELECT a.*, h.days FROM alerts a CROSS JOIN (VALUES(30),(90)) AS h(days)
      LEFT JOIN alert_outcomes o ON o.repo=a.repo AND o.alert_key=a.key AND o.horizon_days=h.days
      WHERE a.detected_at + h.days * interval '1 day' <= ${now}
        AND (o.status IS NULL OR (o.status='incomplete' AND o.assessed_at < ${new Date(+now-DAY)}))
      ORDER BY o.assessed_at NULLS FIRST, a.detected_at, a.repo,a.key,h.days LIMIT 12`;
  for (const a of pending) {
    const term=a.term ?? projects.get(a.repo) ?? a.repo.split("/").pop();
    const replies=await read(term,a.detected_at,new Date(+a.detected_at+a.days*DAY),["上市企业公告","投融资全景分析"]);
    const result=matchOutcome(term,a.detected_at,a.days,replies);
    await sql`INSERT INTO alert_outcomes(repo,alert_key,horizon_days,detected_at,assessed_at,status,next_event,lead_hours)
      VALUES(${a.repo},${a.key},${a.days},${a.detected_at},${now},${result.status},${JSON.stringify(result.next)}::text::jsonb,${result.lead})
      ON CONFLICT(repo,alert_key,horizon_days) DO UPDATE SET assessed_at=excluded.assessed_at,status=excluded.status,
      next_event=excluded.next_event,lead_hours=excluded.lead_hours WHERE alert_outcomes.status='incomplete' AND alert_outcomes.assessed_at<=excluded.assessed_at`;
  }
}

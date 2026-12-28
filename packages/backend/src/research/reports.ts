import { z } from "zod";
import { sql } from "../db.ts";
import { Conflict } from "../audit.ts";
import { publicSignals, repoPattern } from "./public-signals.ts";
import { teamBilling } from "../teams/budget.ts";
import { sourceEvidence } from "../teams/workspace.ts";
import { listedCondition } from "../publication/scope.ts";
import { relatedHistory } from "./vector.ts";
import { assess } from "./analysis.ts";
import { originalEvidence } from "./radar.ts";
import { observeCareers } from "./careers.ts";
import { companyRelations, findCompany, techinTimeline, webAddress, type ChannelResult } from "./techin.ts";

const DAY = 86400000;
export const researchInput = z.object({ topic: z.string().trim().min(2).max(120), repo: z.string().trim().regex(repoPattern).optional(), origin:z.string().regex(/^(story|official|patent|paper|trace)\/[\w.-]+$/).max(180).optional() });
export type ResearchJob = z.infer<typeof researchInput> & { kind: "research"; id: string; actor: string; team?:{id:string;memberId:string;sourceIds:string[]} };

export async function createResearch(job: ResearchJob, now = new Date(), providers = { techinTimeline, publicSignals }) {
  return teamBilling.run(job.team?.id,async()=>{
    if (job.team && !(await sql`SELECT 1 FROM team_members WHERE id=${job.team.memberId} AND team_id=${job.team.id} AND role='editor' AND revoked_at IS NULL`).length) throw new Error("团队编辑权限已失效");
    return buildResearch(job,now,providers);
  });
}

async function buildResearch(job:ResearchJob,now:Date,providers:{techinTimeline:typeof techinTimeline;publicSignals:typeof publicSignals}) {
  const team=job.team?.id ?? null;
  if ((await sql`SELECT 1 FROM research_reports WHERE id=${job.id} AND team_id IS NOT DISTINCT FROM ${team}::uuid`).length) return { id: job.id };
  const start = new Date(+now - 30 * DAY);
  const historyStart = new Date(now);
  historyStart.setUTCFullYear(historyStart.getUTCFullYear() - 3);
  const company=await findCompany(job.topic);
  const terms=[...new Set([job.topic,...company?.aliases ?? []])];
  const [external, techin, articles, history] = await Promise.all([
    providers.publicSignals(job.topic, job.repo, start, now), providers.techinTimeline(job.topic, historyStart, now,undefined,company),
    sql`SELECT title,url,published_at AS at,source_id,substring(text_content FROM greatest(1,hit-100) FOR 450) AS excerpt
      FROM (SELECT a.id,a.title,a.url,a.published_at,a.source_id,
        CASE WHEN ${!!team} AND p.body_mode IS DISTINCT FROM 'full' THEN p.summary ELSE a.body_text END AS text_content
        FROM articles a LEFT JOIN publications p ON p.article_id=a.id WHERE a.published_at BETWEEN ${start} AND ${now}
        ${team ? sql`AND ${listedCondition(now)}` : sql``}) corpus
      CROSS JOIN LATERAL (SELECT min(nullif(position(lower(t.term) in lower(text_content)),0)) AS hit,
        bool_or(position(lower(t.term) in lower(title))>0) AS title_hit FROM unnest(${terms}::text[]) AS t(term)) matched
      WHERE title_hit OR hit IS NOT NULL ORDER BY published_at DESC,id LIMIT 31`,
    sql`SELECT title, url, published_at AS at, source_id FROM techin_history WHERE published_at BETWEEN ${historyStart} AND ${now}
      AND EXISTS (SELECT 1 FROM unnest(${terms}::text[]) AS t(term) WHERE position(lower(t.term) in lower(title)) > 0) ORDER BY published_at DESC, url_key LIMIT 31`,

  ]);
  const channels: ChannelResult[] = [...external, ...techin];
  if (process.env.RESEARCH_VECTORS_ENABLED==="true") channels.push(await relatedHistory(job.topic,historyStart,now));
  if (job.team) channels.push(...await sourceEvidence(job.team.id,job.team.sourceIds,now));
  if (job.origin) {
    const evidence = await originalEvidence(job.origin,job.repo);
    channels.push({channel:"触发事件原始证据",status:evidence.length ? "ok" : "unavailable",evidence});
  }
  if (company?.code && /^[A-Z0-9]{18}$/.test(company.code)) channels.push(await companyRelations(company,now));
  if (company?.website) channels.push(await observeCareers(company.website,now));
  for (const [name, rows] of [["站内资讯", articles], ["Techin 历史舆情", history]] as const) {
    channels.push({ channel: name, status: rows.length > 30 ? "limited" : "ok", evidence: rows.slice(0,30).map(row => ({
      channel: name, title: row.title, excerpt:row.excerpt ?? undefined, at: row.at.toISOString(), reference: row.source_id, url: webAddress(row.url),
    })) });
  }
  const evidence = channels.flatMap(c => c.evidence).sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
  const coverage = channels.map(c => ({ channel: c.channel, status: c.status, count: c.evidence.length }));
  const lines = (recent: boolean) => evidence.flatMap((e,i) => (Date.parse(e.at) >= +start) === recent ?
    [e.at.slice(0,10) + " · " + e.title + " [" + (i+1) + "]",...(e.relations ?? []).map(edge=>"  "+edge.field+" · "+edge.value+" ["+(i+1)+"]")] : []);
  const section = (heading: string, rows: string[]) => [heading, ...(rows.length ? rows : ["未检索到可核对的记录。"]), ""];
  const ranked=evidence.map((item,i)=>({item,i})).filter(({item})=>item.url && item.engagement!==undefined && Date.parse(item.at)>=+start)
    .sort((a,b)=>b.item.engagement!-a.item.engagement! || a.i-b.i).slice(0,12)
    .map(({item,i})=>item.title+" · "+item.engagement+"/100 · "+item.reference+" ["+(i+1)+"]");
  const analysis = await assess(job.topic,evidence,job.id);
  const body = ["# " + job.topic, ...(analysis.length ? section("## 多视角研判",analysis) : ["资料汇编 · 本次无可引用的生成研判。",""]), ...(ranked.length ? section("## 近 30 天互动线索",ranked) : []), ...section("## 近 30 天观测", lines(true)), ...section("## 过去三年历史脉络", lines(false))].join("\n");
  await sql.begin(async tx => {
    const inserted = await tx`INSERT INTO research_reports (id,team_id,topic,repo,created_by,created_at,coverage,evidence)
      VALUES (${job.id},${team},${job.topic},${job.repo ?? null},${job.actor},${now},${JSON.stringify(coverage)}::text::jsonb,${JSON.stringify(evidence)}::text::jsonb)
      ON CONFLICT (id) DO NOTHING RETURNING id`;
    if (inserted.length) await tx`INSERT INTO research_revisions(report_id,version,body,author) VALUES (${job.id},1,${body},${job.actor})`;
  });
  return { id: job.id };
}

export async function recentReports(team:string|null=null) {
  return sql`SELECT id, topic, repo, created_at, coalesce(edition_snapshot LIKE 'compare/%',false) AS comparison FROM research_reports WHERE team_id IS NOT DISTINCT FROM ${team}::uuid ORDER BY created_at DESC, id LIMIT 100`;
}

export async function readReport(id: string,team:string|null=null) {
  const [report] = await sql`SELECT * FROM research_reports WHERE id=${id} AND team_id IS NOT DISTINCT FROM ${team}::uuid`;
  if (!report) return null;
  const revisions = await sql`SELECT version, body, author, note, saved_at FROM research_revisions WHERE report_id=${id} ORDER BY version DESC`;
  return { ...report, evidence: report.evidence, revisions };
}

export const editInput = z.object({ version: z.number().int().positive(), body: z.string().trim().min(1).max(120000), note: z.string().trim().max(2000).default("") });
export async function reviseReport(id: string, input: z.infer<typeof editInput>, author: string,team:string|null=null) {
  return sql.begin(async tx => {
    if (!(await tx`SELECT id FROM research_reports WHERE id=${id} AND team_id IS NOT DISTINCT FROM ${team}::uuid FOR UPDATE`).length) return null;
    const [last] = await tx`SELECT version, body, note, author FROM research_revisions WHERE report_id=${id} ORDER BY version DESC LIMIT 1`;
    if (last.version === input.version + 1 && last.body === input.body && last.note === input.note && last.author === author) return { version: last.version };
    if (last.version !== input.version) throw new Conflict("报告已更新，请核对最新版本后再保存");
    const [saved] = await tx`INSERT INTO research_revisions(report_id,version,body,note,author)
      VALUES (${id},${last.version + 1},${input.body},${input.note},${author}) RETURNING version`;
    return saved;
  });
}

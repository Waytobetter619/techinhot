import { z } from "zod";
import { healSource } from "./self-healing-agent.ts";
import { previewSource, previewStoredSource } from "./preview.ts";
import { sql } from "../db.ts";

const field = z.enum(["title","url","publishedAt","excerpt"]);
const targets = z.array(z.object({
  sourceId: z.string().min(1), fields: z.array(field).min(1),
  minSamples: z.number().int().min(1).max(20).default(1),
  minCoverage: z.number().gt(0).max(1).default(1),
})).max(100);
type Target = z.infer<typeof targets>[number];
type Sample = { title:string; url:string; excerpt:string; publishedAt:string | Date | null };

export function inspectSamples(target: Target, samples: Sample[]) {
  const coverage = Object.fromEntries(target.fields.map(key => {
    const populated = samples.filter(row => {
      const raw = row[key];
      const value = raw instanceof Date ? String(raw) : raw?.trim();
      if (!value) return false;
      if (key === "publishedAt") return Number.isFinite(Date.parse(value));
      if (key === "url") return /^https?:\/\//i.test(value);
      return true;
    }).length;
    return [key, samples.length ? populated / samples.length : 0];
  }));
  const pass = samples.length >= target.minSamples && Object.values(coverage).every(value => value >= target.minCoverage);
  return { status: pass ? "passed" : "degraded", coverage, count: samples.length };
}

export async function runSourceCanaries(now = new Date()) {
  const configured = targets.parse(JSON.parse(process.env.SOURCE_CANARIES_JSON || "[]"));
  for (const target of configured) {
    const [source] = await sql`SELECT enabled FROM sources WHERE id=${target.sourceId}`;
    if (!source?.enabled) continue;
    let result: ReturnType<typeof inspectSamples>;
    try {
      const preview = await previewStoredSource(target.sourceId);
      if (!preview) continue;
      result = inspectSamples(target,preview.items);
      if (result.status === "degraded" && process.env.SOURCE_AUTO_HEAL_ENABLED === "true") {
        const repaired = await healSource(target.sourceId,"worker:field-canary",async candidate=>{
          const retry=inspectSamples(target,(await previewSource(candidate)).items);
          return retry.status==="passed";
        }).catch(()=>null);
        if (repaired?.status==="rule_applied") {
          const updated=await previewStoredSource(target.sourceId);
          if (updated) result=inspectSamples(target,updated.items);
        }
      }
    } catch { result = { status:"unavailable", count:0, coverage:{} }; }
    await sql`INSERT INTO source_canary_results(source_id,checked_on,checked_at,status,sample_count,coverage)
      VALUES(${target.sourceId},${now.toISOString().slice(0,10)},${now},${result.status},${result.count},${JSON.stringify(result.coverage)}::text::jsonb)
      ON CONFLICT(source_id,checked_on) DO UPDATE SET checked_at=excluded.checked_at,status=excluded.status,
      sample_count=excluded.sample_count,coverage=excluded.coverage WHERE source_canary_results.checked_at <= excluded.checked_at`;
  }
}

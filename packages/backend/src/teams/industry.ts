import {materialScope} from "../publication/monitor.ts";
import { z } from "zod";
import { sql } from "../db.ts";
import { industryInputs } from "../publication/industry.ts";
import { extractIndustry } from "./industry-extract.ts";

// Increment on extractor or vocabulary changes. No stale result is exposed
// during rebuild, even if a public correction keeps its previous revision.
export const industryVersion="industry-1";
type Input={record_key:string;article_id:string|null;watch_id:string|null;url_key:string|null;
  revision:number;digest:string;title:string;summary:string};

export async function structureIndustry() {
  if(process.env.COLLECT_ENABLED!=="true")return;
  const inputs=industryInputs();
  const removed=await sql`DELETE FROM industry_documents d WHERE NOT EXISTS (
    SELECT FROM (${inputs}) s WHERE s.record_key=d.record_key)`;
  const rows=await sql<Input[]>`SELECT s.* FROM (${inputs}) s LEFT JOIN industry_documents d USING(record_key)
    WHERE d.extractor IS DISTINCT FROM ${industryVersion} OR s.digest<>d.digest OR s.revision<>d.revision
    ORDER BY s.observed DESC,s.record_key LIMIT 200`;
  let entities=0,events=0;
  for(const row of rows){
    const result=extractIndustry(row.title,row.summary);
    const key=row.record_key;
    await sql.begin(async tx=>{
      // Replace the projection as a single unit, including empty extractions.
      await tx`DELETE FROM industry_documents WHERE record_key=${key}`;
      await tx`INSERT INTO industry_documents(record_key,article_id,watch_id,url_key,revision,digest,extractor)
        VALUES (${key},${row.article_id},${row.watch_id},${row.url_key},${row.revision},${row.digest},${industryVersion})`;
      if(result.entities.length)await tx`INSERT INTO industry_entities(record_key,entity_key,kind,name,aliases,mentions)
        SELECT ${key},x.key,x.kind,x.name,x.aliases,x.mentions FROM jsonb_to_recordset(${tx.json(result.entities)}::jsonb)
          x(key text,kind text,name text,aliases text[],mentions jsonb)`;
      if(result.events.length)await tx`INSERT INTO industry_events(record_key,event_key,category,stage,status,actor_key,
          entity_keys,amount,currency,capacity,capacity_unit,time_expression,details,evidence_field,quote,confidence)
        SELECT ${key},x.* FROM jsonb_to_recordset(${tx.json(result.events)}::jsonb) x(
          event_key text,category text,stage text,status text,actor_key text,entity_keys text[],amount numeric,
          currency text,capacity numeric,capacity_unit text,time_expression text,details jsonb,
          evidence_field text,quote text,confidence text)`;
    });
    entities+=result.entities.length;
    events+=result.events.length;
  }
  return {documents:rows.length,entities,events,removed:removed.count};
}

export const industryQuery=z.object({
  q:z.string().trim().max(120).default(""),kind:z.string().max(32).default(""),
  category:z.string().max(32).default(""),status:z.string().max(32).default(""),
  pack:z.uuid().optional(),scope:z.enum(["all","public","personal","address"]).default("all"),
  offset:z.coerce.number().int().min(0).max(1000000).default(0)
});

export async function industryLedger(member:string,f:z.infer<typeof industryQuery>) {
  const inputs=industryInputs(member);
  const visible=sql`WITH inputs AS MATERIALIZED (${inputs}), visible AS MATERIALIZED (
    SELECT s.*,d.processed_at FROM inputs s JOIN industry_documents d USING(record_key)
    WHERE d.digest=s.digest AND d.revision=s.revision AND d.extractor=${industryVersion}
      AND ${materialScope(member,f.scope,f.pack)}
  ), matched AS (
    SELECT i.* FROM visible v JOIN industry_entities i USING(record_key)
    WHERE (${!f.kind} OR i.kind=${f.kind}) AND (${!f.q} OR
      position(lower(${f.q}) in lower(concat_ws(' ',i.name,array_to_string(i.aliases,' '))))>0)
  ), events AS (
    SELECT e.* FROM industry_events e JOIN visible v USING(record_key)
    WHERE (${!f.category} OR e.category=${f.category}) AND (${!f.status} OR e.status=${f.status})
    AND EXISTS(SELECT FROM matched m WHERE m.record_key=e.record_key AND m.entity_key=ANY(e.entity_keys))
  ), catalog AS (
    SELECT m.* FROM matched m WHERE ${!f.category&&!f.status} OR EXISTS(
      SELECT FROM events e WHERE e.record_key=m.record_key AND m.entity_key=ANY(e.entity_keys))
  )`;
  // Share the visibility and evidence snapshot across counts and both paginated lists.
  // Sparse pack membership badly underestimates join cardinality. Limit the plan
  // choice to this one read, never change settings on the shared connection.
  return sql.begin(async tx=>{
    await tx`SET LOCAL jit=off`;
    await tx`SET LOCAL enable_nestloop=off`;
    const [result]=await tx`${visible}, evidence AS (
    -- Only cluster reports already assigned to one fact. Keep conflicting claims,
    -- missing actors and private evidence separate, even for the same headline.
    SELECT e.*,v.observed,
      CASE WHEN p.fact_id IS NOT NULL AND e.actor_key IS NOT NULL
        THEN 'fact:'||p.fact_id::text ELSE 'record:'||e.record_key||':'||e.event_key END AS anchor,
      json_build_object('url',v.url,'title',v.title,'source',v.source,'quote',e.quote,
        'revision',v.revision,'published_at',v.published_at) AS citation
    FROM events e JOIN visible v USING(record_key) LEFT JOIN publications p ON p.article_id=v.article_id
  ), grouped AS (
    SELECT record_key,event_key,observed,row_number() OVER evidence_group AS pos,
      json_agg(citation) OVER evidence_group AS citations
    FROM evidence WINDOW evidence_group AS (
      PARTITION BY anchor,actor_key,stage,category,status,time_expression,amount,currency,capacity,capacity_unit,
        details->>'round',details->>'modifier',details->>'place'
      ORDER BY observed DESC,record_key,event_key ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
  ), page_keys AS (
    SELECT * FROM grouped WHERE pos=1 ORDER BY observed DESC,record_key,event_key LIMIT 25 OFFSET ${f.offset}
  ), entity_page AS (
    SELECT c.entity_key,min(c.name) AS name,min(c.kind) AS kind,
      count(DISTINCT c.record_key) AS documents,array_agg(DISTINCT alias ORDER BY alias) AS aliases,
      (array_agg(v.url ORDER BY v.observed DESC,v.record_key))[1] AS url
    FROM catalog c JOIN visible v USING(record_key) CROSS JOIN LATERAL unnest(c.aliases) AS alias
    GROUP BY c.entity_key ORDER BY documents DESC,c.entity_key LIMIT 25 OFFSET ${f.offset}
  ), event_page AS (
    SELECT e.*,g.citations,v.title,v.source,v.url,v.published_at,v.processed_at,v.revision,v.watch_id IS NOT NULL AS personal,
      actor.name AS actor,(SELECT jsonb_agg(jsonb_build_object('key',i.entity_key,'kind',i.kind,'name',i.name)
        ORDER BY i.kind,i.name) FROM industry_entities i WHERE i.record_key=e.record_key
          AND i.entity_key=ANY(e.entity_keys)) AS related
    FROM page_keys g JOIN events e USING(record_key,event_key) JOIN visible v USING(record_key)
    LEFT JOIN industry_entities actor ON actor.record_key=e.record_key AND actor.entity_key=e.actor_key
    ORDER BY v.observed DESC,e.record_key,e.event_key
  )
  SELECT json_build_object('entities',count(DISTINCT entity_key),'events',(SELECT count(*) FROM grouped WHERE pos=1),'mentions',(SELECT count(*) FROM events),
    'documents',count(DISTINCT record_key)) AS summary,
    coalesce((SELECT json_agg(r) FROM entity_page r),'[]') AS entities,
    coalesce((SELECT json_agg(r) FROM event_page r),'[]') AS events FROM catalog`;
    return {summary:result!.summary,entities:result!.entities,events:result!.events};
  });
}

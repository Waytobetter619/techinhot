import { sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { TeamBudgetError } from "../teams/budget.ts";
import { embedBatch, EMBEDDING_DIMS, EMBEDDING_MODEL, embeddingsAvailable } from "../providers/embeddings.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { webAddress, type ChannelResult } from "./techin.ts";

async function ready() {
  if (process.env.RESEARCH_VECTORS_ENABLED!=="true" || !embeddingsAvailable() || EMBEDDING_DIMS!==1024) return false;
  const [row]=await sql`SELECT to_regtype('vector') IS NOT NULL AS enabled`;
  return row.enabled===true;
}

export async function indexHistory() {
  if (!await ready()) return;
  const rows=await sql`SELECT h.source_id,h.url_key,h.title FROM techin_history h LEFT JOIN history_vectors v
    ON v.source_id=h.source_id AND v.url_key=h.url_key AND v.model=${EMBEDDING_MODEL}
    WHERE h.published_at BETWEEN now()-interval '3 years' AND now() AND v.title IS DISTINCT FROM h.title
    ORDER BY h.published_at DESC,h.source_id,h.url_key LIMIT 10`;
  if (!rows.length) return;
  const items=rows.map(r=>String(r.title).slice(0,2000));
  const {vectors,receiptId}=await embedBatch(items,"research-history:"+sha256(JSON.stringify(items)));
  await sql.begin(async tx=>{
    for (const [i,r] of rows.entries()) await tx`INSERT INTO history_vectors(source_id,url_key,model,title,embedding)
      SELECT h.source_id,h.url_key,${EMBEDDING_MODEL},h.title,${vectors[i]!}::real[] FROM techin_history h
      WHERE h.source_id=${r.source_id} AND h.url_key=${r.url_key} AND h.title=${r.title}
      ON CONFLICT(source_id,url_key,model) DO UPDATE SET title=excluded.title,embedding=excluded.embedding,indexed_at=now()`;
    await completeReceipt(tx,receiptId);
  });
}

export async function relatedHistory(topic:string,start:Date,end:Date):Promise<ChannelResult> {
  const channel="历史语义近邻";
  try {
    if (!await ready()) return {channel,status:"unavailable",evidence:[]};
    const {vectors,receiptId}=await embedBatch([topic],"research-query:"+sha256(topic));
    const rows=await sql`SELECT h.source_id,h.title,h.url,h.published_at FROM history_vectors v
      JOIN techin_history h USING(source_id,url_key) WHERE v.model=${EMBEDDING_MODEL} AND h.title=v.title
      AND h.published_at BETWEEN ${start} AND ${end}
      ORDER BY v.embedding::vector(1024) <=> ${JSON.stringify(vectors[0])}::text::vector(1024) LIMIT 10`;
    await completeReceipt(sql,receiptId);
    return {channel,status:"ok",evidence:rows.map(r=>({channel,title:r.title,at:r.published_at.toISOString(),
      reference:r.source_id+" · 语义相关材料",url:webAddress(r.url)}))};
  } catch (error) {
    if (error instanceof TeamBudgetError) throw error;
    return {channel,status:"unavailable",evidence:[]};
  }
}

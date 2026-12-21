import { z } from "zod";
import { Conflict } from "../audit.ts";
import { sql,type Tx } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import type { TeamMember } from "./workspace.ts";
import type { Investigation } from "./monitors.ts";

export const searchQuery=z.string().trim().min(1).max(120);
type Request=Extract<Investigation,{provider:"yuanbao"}>;

// No query text in the authorization ledger. A change to the request scope
// requires fresh review, even for an identical query.
export function yuanbaoBody(query:string){
  return JSON.stringify({Query:query,Cnt:10,Freshness:"d30"});
}

export async function prepareReview(m:TeamMember,query:string){
  const [review]=await sql`INSERT INTO yuanbao_reviews(team_id,member_id,query_hash,expires_at)
    VALUES(${m.team_id},${m.id},${sha256(yuanbaoBody(query))},now()+interval '10 minutes')
    RETURNING id,requested_at,expires_at`;
  return {id:review!.id,requestedAt:review!.requested_at,expiresAt:review!.expires_at,query};
}

// Must commit in the same transaction as the corresponding queued job.
export async function approveSearch(tx:Tx,job:Request){
  const [row]=await tx`UPDATE yuanbao_reviews SET approved_at=now()
    WHERE id=${job.reviewId} AND member_id=${job.member} AND team_id=${job.team}
      AND query_hash=${sha256(yuanbaoBody(job.query))} AND expires_at>now()
      AND approved_at IS NULL AND used_at IS NULL RETURNING id`;
  if(!row)throw new Conflict("搜索词已变更或核验已失效，请重新核验");
}

// Old queued jobs, replays and approvals revoked before dispatch fail closed.
export async function consumeReview(job:Request) {
  if(job.confirmed!==true||!job.reviewId)throw new Error("未核验元宝搜索");
  const [row]=await sql`UPDATE yuanbao_reviews r SET used_at=now()
    FROM team_members m WHERE r.id=${job.reviewId} AND r.member_id=${job.member} AND r.team_id=${job.team}
      AND m.id=r.member_id AND m.team_id=r.team_id AND m.role='editor' AND m.revoked_at IS NULL
      AND r.query_hash=${sha256(yuanbaoBody(job.query))} AND r.expires_at>now()
      AND r.approved_at IS NOT NULL AND r.used_at IS NULL RETURNING r.id`;
  if(!row)throw new Error("元宝搜索核验已失效");
}

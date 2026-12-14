import { randomBytes,randomUUID } from "node:crypto";
import { z } from "zod";
import { sql } from "../db.ts";
import { audit } from "../audit.ts";
import { sha256 } from "../lib/ids.ts";
import { config } from "../config.ts";
import { feedEntries,readListing } from "../sources/probe-gateway.ts";
import type { ChannelResult } from "../research/techin.ts";

export const teamName=z.string().trim().min(1).max(100);
export const monthlyLimit=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const memberInput=z.object({name:teamName,role:z.enum(["reader","editor"])});
export const sourceInput=z.object({name:teamName,url:z.string().max(2048).url().refine(raw=>{
  const u=new URL(raw);
  return u.protocol==="https:" && !u.username && !u.password && !u.hash;
},"信源须使用 HTTPS")}).strict();

export interface TeamMember {id:string; team_id:string; name:string; role:"reader"|"editor"; team_name:string}

export async function issueMember(team:string,input:z.infer<typeof memberInput>,actor:string) {
  const token=randomBytes(32).toString("base64url");
  return sql.begin(async tx=>{
    const [row]=await tx`INSERT INTO team_members(id,team_id,name,role,key_hash)
    SELECT ${randomUUID()},id,${input.name},${input.role},${sha256(token)} FROM teams WHERE id=${team}
    RETURNING id,name,role`;
    if (!row) return null;
    await audit(actor,"team.issue-member",row.id,null,null,{team,role:input.role},{db:tx});
    return {...row,token};
  });
}

export async function authenticateMember(auth:string|undefined) {
  const key=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth ?? "")?.[1];
  if (!key) return null;
  const [member]=await sql<TeamMember[]>`SELECT m.id,m.team_id,m.name,m.role,t.name AS team_name
    FROM team_members m JOIN teams t ON t.id=m.team_id WHERE m.key_hash=${sha256(key)} AND m.revoked_at IS NULL`;
  return member ?? null;
}

export async function privateSources(team:string) {
  return sql`SELECT id,name,url FROM team_sources WHERE team_id=${team}
    UNION ALL SELECT w.id,w.name,'个人分享' FROM member_watches w JOIN shared_watches sh ON sh.watch_id=w.id
      JOIN team_members m ON m.id=w.member_id WHERE m.team_id=${team} AND m.revoked_at IS NULL ORDER BY name,id`;
}

// Read legacy team feeds on demand. Explicit personal shares use the saved, filtered revisions.
// An operator's private-network collection override must never apply to member URLs.
export async function sourceEvidence(team:string,ids:string[],now:Date,read=readListing):Promise<ChannelResult[]> {
  if (!ids.length) return [];
  const rows=await sql`SELECT id,name,url FROM team_sources WHERE team_id=${team} AND id IN ${sql(ids)} ORDER BY id`;
  const shared=await sql`SELECT w.id,w.name FROM member_watches w JOIN team_members m ON m.id=w.member_id
    JOIN shared_watches sh ON sh.watch_id=w.id WHERE m.team_id=${team} AND m.revoked_at IS NULL AND w.id IN ${sql(ids)}`;
  if (rows.length+shared.length!==new Set(ids).size) throw new Error("所选信源已不可用");
  const saved=await Promise.all(shared.map(async w=>{
    const channel="团队分享 · "+w.name;
    const items=await sql`SELECT * FROM (
      SELECT DISTINCT ON (url_key) title,url,excerpt,published_at,observed_at,revision,url_key FROM watch_evidence
      WHERE watch_id=${w.id} ORDER BY url_key,revision DESC
    ) latest ORDER BY observed_at DESC,url_key LIMIT 101`;
    return {channel,status:items.length>100?"limited":"ok",evidence:items.slice(0,100).map(i=>({
      channel,title:i.title,url:i.url,excerpt:i.excerpt,reference:"分享记录 v"+i.revision,at:(i.published_at??i.observed_at).toISOString()
    }))} satisfies ChannelResult;
  }));
  const live=await Promise.all(rows.map(async r=>{
    const channel="团队信源 · "+r.name;
    try {
      if (config.allowPrivateNetworkFetch) throw new Error("团队信源需要公网地址检查");
      const page=await read(r.url);
      const feed=feedEntries(page.html,page.url);
      if (!feed) throw new Error("暂不支持的订阅格式");
      return {channel,status:feed.samples.length>100?"limited":"ok",evidence:feed.samples.slice(0,100).map(s=>({
        channel,title:s.title,url:s.url,excerpt:s.excerpt,reference:s.published?"订阅条目 · 发布时间":"订阅条目 · 采集观察时间",at:s.published ?? now.toISOString()
      }))} satisfies ChannelResult;
    } catch {return {channel,status:"unavailable" as const,evidence:[]};}
  }));
  return [...saved,...live];
}

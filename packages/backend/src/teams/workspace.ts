import { randomBytes,randomUUID } from "node:crypto";
import { z } from "zod";
import { sql } from "../db.ts";
import { audit } from "../audit.ts";
import { sha256 } from "../lib/ids.ts";
import { config } from "../config.ts";
import { nativeFeed,readListing } from "../sources/probe-gateway.ts";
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
  return sql`SELECT id,name,url FROM team_sources WHERE team_id=${team} ORDER BY name,id`;
}

// Selected feeds are read on demand. Only the team's report stores its samples.
// An operator's private-network collection override must never apply to member URLs.
export async function sourceEvidence(team:string,ids:string[],now:Date,read=readListing):Promise<ChannelResult[]> {
  if (!ids.length) return [];
  const rows=await sql`SELECT id,name,url FROM team_sources WHERE team_id=${team} AND id IN ${sql(ids)} ORDER BY id`;
  if (rows.length!==new Set(ids).size) throw new Error("所选信源已不可用");
  return Promise.all(rows.map(async r=>{
    const channel="团队信源 · "+r.name;
    try {
      if (config.allowPrivateNetworkFetch) throw new Error("团队信源需要公网地址检查");
      const page=await read(r.url);
      const feed=nativeFeed(page.html,page.url);
      if (!feed) throw new Error("暂不支持的订阅格式");
      return {channel,status:feed.samples.length===3?"limited":"ok",evidence:feed.samples.map(s=>({
        channel,title:s.title,url:s.url,reference:"订阅条目 · 采集观察时间",at:now.toISOString()
      }))} satisfies ChannelResult;
    } catch {return {channel,status:"unavailable" as const,evidence:[]};}
  }));
}

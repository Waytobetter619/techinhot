import { randomBytes,randomUUID,scrypt,timingSafeEqual } from "node:crypto";
import {promisify} from "node:util";
import { z } from "zod";
import { sql } from "../db.ts";
import { audit,Conflict } from "../audit.ts";
import { sha256 } from "../lib/ids.ts";
import { config } from "../config.ts";
import { feedEntries,readListing } from "../sources/probe-gateway.ts";
import type { ChannelResult } from "../research/techin.ts";

export const teamName=z.string().trim().min(1).max(100);
export const monthlyLimit=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const memberUsername=z.string().trim().min(2,"账号至少 2 位").max(64).regex(/^[a-zA-Z0-9._@-]+$/,"账号仅支持字母、数字及 . _ @ -");
export const memberPassword=z.string().min(6,"密码至少 6 位").max(128);
export const memberInput=z.object({name:teamName,username:memberUsername,password:memberPassword,role:z.enum(["reader","editor"])});
export const loginInput=z.object({username:z.string().trim().min(1).max(64),password:z.string().min(1).max(128)}).strict();
export const sourceInput=z.object({name:teamName,url:z.string().max(2048).url().refine(raw=>{
  const u=URL.parse(raw);if(!u)return false;
  return u.protocol==="https:" && !u.username && !u.password && !u.hash;
},"信源须使用 HTTPS")}).strict();

export interface TeamMember {id:string; team_id:string; name:string; username:string|null; role:"reader"|"editor"; team_name:string}

const derive=promisify(scrypt);
async function hashPassword(password:string) {
  const salt=randomBytes(16).toString("hex");
  const derived=((await derive(password,salt,64)) as Buffer).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

async function verifyPassword(password:string,stored:string|null|undefined) {
  if (!stored) return false;
  const parts=stored.split("$");
  if (parts.length!==3 || parts[0]!=="scrypt") return false;
  const [,salt,expectedHex]=parts;
  const expected=Buffer.from(expectedHex,"hex");
  const actual=await derive(password,salt,64) as Buffer;
  return expected.length===actual.length && timingSafeEqual(expected,actual);
}

export async function issueMember(team:string,input:z.infer<typeof memberInput>,actor:string) {
  const username=input.username.toLowerCase();
  const pwHash=await hashPassword(input.password);
  try {
    return await sql.begin(async tx=>{
      const placeholder=sha256(randomBytes(32).toString("hex"));
      const [row]=await tx`INSERT INTO team_members(id,team_id,name,username,password_hash,role,key_hash)
        SELECT ${randomUUID()},id,${input.name},${username},${pwHash},${input.role},${placeholder} FROM teams WHERE id=${team}
        RETURNING id,name,username,role`;
      if (!row) return null;
      await audit(actor,"team.create-member",row.id,null,null,{team,username,role:input.role},{db:tx});
      return row;
    });
  } catch (e) {
    if ((e as {code?:string}).code==="23505") throw new Conflict("该登录账号已存在");
    throw e;
  }
}

export async function resetMemberPassword(team:string,memberId:string,password:string,actor:string,username?:string) {
  const pwHash=await hashPassword(password);
  return sql.begin(async tx=>{
    const [row]=await tx`UPDATE team_members SET password_hash=${pwHash},username=coalesce(username,${username?.toLowerCase()??null})
      WHERE team_id=${team} AND id=${memberId} AND revoked_at IS NULL AND (username IS NOT NULL OR ${!!username}) RETURNING id,name,username,role`;
    if (!row) return null;
    await tx`DELETE FROM team_sessions WHERE member_id=${memberId}`;
    await audit(actor,"team.reset-password",row.id,null,null,{team},{db:tx});
    return row;
  });
}

export async function loginMember(username:string,password:string) {
  const [row]=await sql<(TeamMember & {password_hash:string|null})[]>`
    SELECT m.id,m.team_id,m.name,m.username,m.role,m.password_hash,t.name AS team_name
    FROM team_members m JOIN teams t ON t.id=m.team_id
    WHERE lower(m.username)=lower(${username}) AND m.revoked_at IS NULL`;
  if (!row || !await verifyPassword(password,row.password_hash)) return null;
  const token=randomBytes(32).toString("base64url");
  const [issued]=await sql`INSERT INTO team_sessions(token_hash,member_id) SELECT ${sha256(token)},id FROM team_members
    WHERE id=${row.id} AND revoked_at IS NULL AND password_hash=${row.password_hash} FOR UPDATE RETURNING member_id`;
  if (!issued) return null;
  const {password_hash:_ignored,...member}=row;
  return {token,member};
}

export async function logoutMember(auth:string|undefined) {
  const key=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth ?? "")?.[1];
  if (!key) return;
  await sql`DELETE FROM team_sessions WHERE token_hash=${sha256(key)}`;
}

export async function authenticateMember(auth:string|undefined) {
  const key=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth ?? "")?.[1];
  if (!key) return null;
  const [member]=await sql<TeamMember[]>`SELECT m.id,m.team_id,m.name,m.username,m.role,t.name AS team_name
    FROM team_sessions s JOIN team_members m ON m.id=s.member_id JOIN teams t ON t.id=m.team_id
    WHERE s.token_hash=${sha256(key)} AND s.expires_at>now() AND m.revoked_at IS NULL`;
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

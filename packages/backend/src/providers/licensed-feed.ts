import { sendAlert } from "../notify/feishu.ts";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { guardedFetch } from "../lib/http-fetch.ts";
import { sql } from "../db.ts";
import { paidRequest, completeReceipt, assertAccepted } from "./receipts.ts";

const platformHosts: Record<string,string[]> = {
  wechat:["mp.weixin.qq.com"], x:["x.com","twitter.com"], zhihu:["zhihu.com"],
  douyin:["douyin.com"], xiaohongshu:["xiaohongshu.com"],
};
const profile=z.object({
  platform:z.enum(["wechat","x","zhihu","douyin","xiaohongshu"]),
  endpoint:z.url().startsWith("https://"), priceCny:z.number().nonnegative(),
  sessions:z.array(z.object({account:z.string().min(1),expiresAt:z.iso.datetime({offset:true}),
    header:z.enum(["Authorization","Cookie","X-Api-Key"]),value:z.string().min(1).regex(/^[^\r\n]+$/)})).min(1),
});
async function profiles() {
  if (!process.env.SOURCE_PARTNER_SESSIONS_FILE) return [];
  return z.array(profile).max(20).parse(JSON.parse(await readFile(process.env.SOURCE_PARTNER_SESSIONS_FILE,"utf8")));
}
export async function sessionInventory(now=new Date()) {
  return (await profiles()).flatMap(p=>p.sessions.map(s=>({platform:p.platform,account:s.account,
    expiresAt:s.expiresAt,status:Date.parse(s.expiresAt)<=+now?"expired":"active"})));
}
export async function checkPartnerSessions(now=new Date()) {
  const sessions=await sessionInventory(now);
  const due=sessions.filter(s=>Date.parse(s.expiresAt)<=+now+86400000);
  if (due.length && process.env.FEISHU_INTERNAL_ENABLED==="true") await sendAlert("采集渠道授权需要续期",
    due.map(s=>s.platform+" · "+s.account+" · "+s.expiresAt));
  await sql.begin(async tx=>{
    await tx`LOCK TABLE partner_session_health IN SHARE ROW EXCLUSIVE MODE`;
    await tx`DELETE FROM partner_session_health`;
    for (const s of sessions) await tx`INSERT INTO partner_session_health(platform,account,expires_at,observed_at)
      VALUES(${s.platform},${s.account},${s.expiresAt},${now}) ON CONFLICT(platform,account) DO UPDATE SET expires_at=excluded.expires_at`;
  });
}
export function targetPlatform(target:string) {
  const url=URL.parse(target);
  if (!url || url.protocol!=="https:" || url.username || url.password || url.port) return undefined;
  const host=url.hostname.replace(/^www\./,"");
  return Object.keys(platformHosts).find(p=>platformHosts[p]!.includes(host));
}
const items=z.array(z.object({title:z.string().trim().min(1),url:z.url().regex(/^https?:\/\//),
  publishedAt:z.iso.datetime({offset:true}).optional(),summary:z.string().max(8000).optional()})).max(100);

export async function licensedListing(target:string,platform:string,subject:string,now=new Date()) {
  if (!platformHosts[platform] || targetPlatform(target)!==platform) throw new Error("授权渠道与目标不符");
  const p=(await profiles()).find(p=>p.platform===platform);
  const session=p?.sessions.find(s=>Date.parse(s.expiresAt)>+now);
  if (!p || !session) throw new Error("授权渠道会话未配置或已过期");
  if (process.env.COLLECT_ENABLED!=="true") throw new Error("授权渠道采集未启用");
  const endpoint=new URL(p.endpoint);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("授权地址须为固定的 HTTPS 接口");
  if (p.priceCny>0 && !(await sql`SELECT 1 FROM budgets WHERE service=${"licensed-"+platform}`).length) throw new Error("请先为签约渠道设置调用预算");
  const receipt=await paidRequest({service:"licensed-"+platform,purpose:"licensed_listing",subject,
    identity:{target,endpoint:endpoint.href,account:session.account,window:Math.floor(+now/300000)},
    requestSummary:{platform,account:session.account}},async()=>{
      endpoint.searchParams.set("target",target);
      const response=await guardedFetch(endpoint.href,{headers:{[session.header]:session.value,accept:"application/json"},
        maxRedirects:0,timeoutMs:15000,maxBytes:1_000_000});
      assertAccepted("licensed-"+platform,response.status,"");
      const parsed=items.parse(JSON.parse(response.text()).items);
      return {response:{items:parsed},cost:{amount:p.priceCny,currency:"CNY",basis:"estimated"}};
    });
  await completeReceipt(sql,receipt.receiptId);
  return items.parse((receipt.response as {items:unknown}).items);
}

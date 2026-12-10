import { createHash } from "node:crypto";
import type { ChannelResult, Evidence } from "@aihot/backend/research/techin";

export type Activity = { channel: string; recent: number; prior: number; latest: Evidence };
export function officialActivity(replies: ChannelResult[], term: string, now: Date): Activity[] {
  const day = 86400000;
  const boundary = now.toISOString().slice(0,10);
  const week = new Date(Date.parse(boundary) - 6*day).toISOString().slice(0,10);
  const start = new Date(Date.parse(boundary) - 34*day).toISOString().slice(0,10);
  const output: Activity[] = [];
  for (const reply of replies) {
    if (reply.status !== "ok" || !["招投标分析","产业政策分析"].includes(reply.channel)) continue;
    const records = new Map<string,Evidence>();
    for (const e of reply.evidence) {
      if (e.at < start || e.at > boundary || !e.title.toLowerCase().includes(term.toLowerCase())) continue;
      if (reply.channel === "产业政策分析" && (!/征求意见|公开征求/.test(e.title) || !e.url)) continue;
      const key = e.url || e.reference;
      if (!records.has(key) || records.get(key)!.at < e.at) records.set(key,e);
    }
    const recent = [...records.values()].filter(e => e.at >= week).sort((a,b) => b.at.localeCompare(a.at) || a.reference.localeCompare(b.reference));
    const prior = records.size - recent.length;
    if (recent.length * 4 > prior) output.push({ channel: reply.channel, recent: recent.length, prior, latest: recent[0]! });
  }
  return output;
}

export function alertFingerprint(channels: Activity[]) {
  return createHash("sha256").update(JSON.stringify(channels.map(c=>[c.channel,c.latest.reference,c.latest.at]).sort())).digest("hex");
}

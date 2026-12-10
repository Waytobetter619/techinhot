import { createHash } from "node:crypto";
import { sql } from "../db.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";
import { readRadar } from "./radar.ts";

function reportId(key:string) {
  const hex=createHash("sha256").update(key).digest("hex");
  return [hex.slice(0,8),hex.slice(8,12),"5"+hex.slice(13,16),"8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

export async function enqueueAssessments(now=new Date()) {
  const radar=await readRadar();
  const fresh=+now-86400000;
  const candidates=[
    ...radar.signals.filter(s=>+s.at>=fresh).map(s=>({origin:String(s.origin),topic:String(s.topic),repo:String(s.repo)})),
    ...radar.hot.slice(0,Math.ceil(radar.hot.length*0.05)).filter(s=>Date.parse(s.at)>=fresh).map(s=>({origin:s.origin,topic:s.topic,repo:undefined})),
  ];
  for (const item of candidates) {
    const id=reportId((item.repo ?? "")+"/"+item.origin);
    if ((await sql`SELECT 1 FROM research_reports WHERE id=${id}`).length) continue;
    await enqueue(QUEUES.inspectSource,{...item,kind:"research",actor:"worker:research",id},{singletonKey:"research:"+id});
  }
}

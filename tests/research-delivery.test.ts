import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createResearch, readReport, reviseReport } from "../packages/backend/src/research/reports.ts";
import { detailRows } from "../packages/backend/src/research/techin.ts";
import { markets, pullRequests } from "../packages/backend/src/research/public-signals.ts";
import { officialActivity } from "../modules/paper-github/official.ts";

const now = new Date("2026-12-10T04:00:00Z");
const start = new Date(+now - 30*86400000);

test("research reads dated PR counts independently and checks market outcome labels", async () => {
  const prs = await pullRequests("example/research", start, now, async url => {
    const q = url.searchParams.get("q")!;
    assert.ok(q.includes("2026-11-10T04:00:00Z..2026-12-10T04:00:00Z"));
    return { incomplete_results:false, total_count:q.includes("merged:") ? 9 : 15 };
  });
  assert.match(prs[0]!.title,/新建 15/);
  assert.match(prs[1]!.title,/合并 9/);
  await assert.rejects(pullRequests("example/research",start,now,async()=>({incomplete_results:true,total_count:10})));
  const row = { question:"Market",updatedAt:now.toISOString(),outcomes:'["No","Yes"]',outcomePrices:'["0.8","0.2"]' };
  const prices = await markets("topic",start,now,async()=>({events:[{slug:"example",markets:[row,{...row,updatedAt:"2020-01-01"}]}]}));
  assert.equal(prices.length,1);assert.match(prices[0]!.reference,/20.0%/);
});

test("Techin responses preserve source labels and incomplete official windows never trigger", () => {
  const fields=["政策标题","政策原文URL","发布日期"];
  const text="| 政策标题 | 政策原文URL | 发布日期 |\n| --- | --- | --- |\n| 液冷公开征求意见 | https://example.org/draft | 2026-12-08 |\n\n_Only showing 1 row_";
  const [r]=detailRows(text,fields);
  assert.equal(r!["发布日期"],"2026-12-08");
  assert.throws(()=>detailRows(text,fields.toReversed()));
  const e={channel:"产业政策分析",title:r!["政策标题"]!,at:r!["发布日期"]!,url:r!["政策原文URL"]!,reference:r!["政策原文URL"]!};
  const counts=officialActivity([{channel:e.channel,status:"ok",evidence:[e,e,{...e,title:"液冷通知",url:"https://example.org/non-draft"}]}],"液冷",now);
  assert.equal(counts.length,1);assert.equal(counts[0]!.recent,1);
  assert.deepEqual(officialActivity([{channel:e.channel,status:"limited",evidence:[e]}],"液冷",now),[]);
});

test("report jobs persist evidence once, expose coverage, and reject stale report revisions", async () => {
  const id=randomUUID();
  const job={kind:"research" as const,id,actor:"test",topic:"研究样本"};
  const providers={ techinTimeline:async()=>[],publicSignals:async()=>[{channel:"HN",status:"ok" as const,
    evidence:[{channel:"HN",title:"研究样本",reference:"item/1",at:now.toISOString(),url:"https://example.org/1"}]}]};
  await Promise.all([createResearch(job,now,providers),createResearch(job,now,providers)]);
  const first=await readReport(id);
  assert.equal(first?.revisions.length,1);
  assert.match(first!.revisions[0]!.body,/研究样本 \[1\]/);
  await reviseReport(id,{version:1,body:"核对后的报告",note:"复核来源"},"editor");
  await assert.rejects(reviseReport(id,{version:1,body:"过期编辑",note:""},"other"));
  assert.equal((await readReport(id))!.revisions.length,2);
});

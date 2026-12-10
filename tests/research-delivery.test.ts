import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closeDb, sql } from "../packages/backend/src/db.ts";
import { unzipSync, strFromU8 } from "fflate";
import { scanPaperGithub } from "../modules/paper-github/signals.ts";
import { matchOutcome } from "../modules/paper-github/outcomes.ts";
import { recordSourceEconomy, economyList } from "../packages/backend/src/research/economy.ts";
import {compareReports,relatedEvidence} from "../packages/backend/src/research/compare.ts";
import {validateWindows} from "../modules/paper-github/validation.ts";
import {evidenceRelations} from "../packages/backend/src/research/techin.ts";
import { copyEdition } from "../packages/backend/src/research/editions.ts";
import { reportWord } from "../packages/backend/src/research/word.ts";
import { groundedFindings } from "../packages/backend/src/research/analysis.ts";
import { careerPage, jobPostings } from "../packages/backend/src/research/careers.ts";
import { captionExcerpts } from "../packages/backend/src/research/youtube.ts";
import { inspectSamples } from "../packages/backend/src/sources/canary.ts";
after(closeDb);
import { createResearch, readReport, reviseReport } from "../packages/backend/src/research/reports.ts";
import { detailRows, mentionsTopic } from "../packages/backend/src/research/techin.ts";
import { markets, pullRequests,discussions,activeRepositories,paperResults } from "../packages/backend/src/research/public-signals.ts";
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
  const paper='<entry><id>http://arxiv.org/abs/2612.00001</id><title>Sample</title><published>2026-12-01T00:00:00Z</published></entry>';
  assert.equal(paperResults("<feed>"+paper+"</feed>",start,now)[0]?.url,"https://arxiv.org/abs/2612.00001");
  assert.equal(paperResults("<feed>"+paper.replace("2026-12-01","2010-01-01")+"</feed>",start,now).length,0);
  const [hn]=await discussions("topic",start,now,async()=>({hits:[{objectID:"1",title:"sample",created_at:now.toISOString(),points:50,num_comments:25}]}));
  assert.equal(hn?.engagement,20);
  const [repo]=await activeRepositories("topic",start,now,async()=>({incomplete_results:false,items:[{full_name:"sample/project",description:null,pushed_at:now.toISOString(),stargazers_count:90}]}));
  assert.equal(repo?.engagement,44);
  const prices = await markets("topic",start,now,async()=>({events:[{slug:"example",markets:[row,{...row,updatedAt:"2020-01-01"},{...row,outcomePrices:null},{...row,outcomes:"incomplete"}]}]}));
  assert.equal(prices.length,1);assert.match(prices[0]!.reference,/20.0%/);
});

test("Techin responses preserve source labels and incomplete official windows never trigger", () => {
  const fields=["政策标题","政策原文URL","发布日期"];
  const text="| 政策标题 | 政策原文URL | 发布日期 |\n| --- | --- | --- |\n| 液冷公开征求意见 | https://example.org/draft | 2026-12-08 |\n\n_Only showing 1 row_";
  const [r]=detailRows(text,fields);
  assert.equal(mentionsTopic("血液冷藏运输车采购项目","液冷"),false);
  assert.equal(mentionsTopic("数据中心液冷系统设备采购","液冷"),true);
  assert.equal(mentionsTopic("Open3DPlus","Open3D"),false);
  assert.equal(r!["发布日期"],"2026-12-08");
  assert.throws(()=>detailRows(text,fields.toReversed()));
  const e={channel:"产业政策分析",title:r!["政策标题"]!,at:r!["发布日期"]!,url:r!["政策原文URL"]!,reference:r!["政策原文URL"]!};
  const counts=officialActivity([{channel:e.channel,status:"ok",evidence:[e,e,{...e,title:"液冷通知",url:"https://example.org/non-draft"}]}],"液冷",now);
  assert.equal(counts.length,1);assert.equal(counts[0]!.recent,1);
  assert.deepEqual(officialActivity([{channel:e.channel,status:"limited",evidence:[e]}],"液冷",now),[]);
});

test("canaries, caption timestamps, career links and citations verify actual source material", () => {
  const sample = {title:"Title",url:"https://example.org",excerpt:"",publishedAt:null};
  assert.equal(inspectSamples({sourceId:"s",fields:["excerpt"],minSamples:1,minCoverage:1},[sample]).status,"degraded");
  assert.deepEqual(captionExcerpts("WEBVTT\n\n00:01:15.000 --> 00:01:20.000\nResearch topic","topic"),[{text:"Research topic",seconds:75}]);
  assert.equal(careerPage('<a href="/careers">Careers</a>',"https://example.org"),"https://example.org/careers");
  assert.deepEqual(jobPostings('<a href="/careers">Careers</a>',"https://example.org/"),[]);
  const job = '<script type="application/ld+json">{"@type":"JobPosting","title":"Engineer","url":"/vacancy/1"}</script>';
  assert.equal(jobPostings(job,"https://example.org/careers")[0]?.url,"https://example.org/vacancy/1");
  assert.throws(()=>groundedFindings({findings:[{perspective:"技术演进",hypothesis:"研判假设",quote:"缺少摘录",citation:1}]},[]));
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

test("comparison preserves independent coverage, evidence edges and shared references",async()=>{
  const ids=[randomUUID(),randomUUID()];
  const relations=evidenceRelations({"IPC主分类号":"G06N","发明人名称列表":"[\"甲\",\"乙\"]"},["IPC主分类号","发明人名称列表"]);
  assert.equal(relations.length,3);
  assert.deepEqual(evidenceRelations({"发明人名称列表":"署名甲 / 署名乙","IPC主分类号":"H01L21/78"},["发明人名称列表","IPC主分类号"]).map(e=>e.value),["署名甲","署名乙","H01L21/78"]);
  for (const [i,id] of ids.entries()) {
    const channels=[{channel:"专利",status:"limited" as const,evidence:[{channel:"专利",title:"观测对象"+i,at:"2026-12-01",
      url:"https://example.org/shared",reference:"P"+i,relations}]}];
    await createResearch({kind:"research",actor:"test",id,topic:"技术方向"+i},now,{techinTimeline:async()=>channels,publicSignals:async()=>[]});
  }
  await reviseReport(ids[1]!,{version:1,body:"第二份经核验的解释 [1]",note:"校对"},"editor");
  const results=await Promise.all([compareReports(ids[0]!,ids[1]!,"editor"),compareReports(ids[0]!,ids[1]!,"editor")]);
  assert.ok(results[0]);assert.equal(results[0].id,results[1]?.id);
  const report=await readReport(results[0].id);
  assert.match(report!.revisions[0]!.body,/共同出处\nhttps:\/\/example.org\/shared/);
  assert.match(report!.revisions[0]!.body,/限量/);
  assert.ok(report!.revisions[0]!.body.includes("第二份经核验的解释 [2]"));
  assert.equal((await relatedEvidence("IPC主分类号","G06N")).length,2);
  assert.equal((await relatedEvidence("发明人名称列表","G06N")).length,0);
  assert.equal(await compareReports(results[0].id,ids[1]!,"editor"),null);
});

test("concurrent edition copies keep the source issue and one editable evidence snapshot",async()=>{
  const content={kind:"weekly",title:"产业周报",overview:"本期观察",themes:[{heading:"开源",summary:"技术变化",storyRefs:[{
    itemId:"archived-proof",title:"开源实测",sourceName:"上游",sourceUrl:"https://example.org/proof",firstParty:true
  }]}]};
  await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at) VALUES
    ('weekly','2026-W01',now(),now(),${sql.json(content)},now())`;
  const copies=await Promise.all([copyEdition("weekly","2026-W01","editor"),copyEdition("weekly","2026-W01","editor")]);
  assert.ok(copies[0]);assert.equal(copies[0].id,copies[1]?.id);
  const saved=await readReport(copies[0].id);
  assert.equal(saved?.revisions.length,1);assert.match(saved!.revisions[0]!.body,/开源实测/);
  assert.equal(saved!.evidence[0].url,"https://example.org/proof");
});

test("procurement and draft policy independently trigger a single alert; outcomes use later dated evidence", async () => {
  const prev=process.env.PATENT_PROJECTS_JSON;
  process.env.PATENT_PROJECTS_JSON=JSON.stringify({"example/thermal":"液冷技术"});
  try {
    const channels=["招投标分析","产业政策分析"].map(channel=>({channel,status:"ok" as const,evidence:[{
      channel,title:"液冷技术"+(channel==="产业政策分析"?"公开征求意见":"设备采购"),at:"2026-12-09",
      reference:channel,url:channel==="产业政策分析"?"https://example.org/draft":undefined
    }]}));
    const scan=()=>scanPaperGithub(now,async()=>({complete:true,commits:[]}),async()=>({prior:0,recent:[]}),async()=>channels);
    await scan(); await scan();
    const rows=await sql`SELECT channels FROM official_signal_alerts WHERE repo='example/thermal'`;
    assert.equal(rows.length,1);assert.equal(rows[0]!.channels.length,2);
    const label={repo:"example/thermal",start:"2026-12-10T00:00:00Z",end:"2026-12-11T00:00:00Z",expected:true,basis:"独立样本"};
    const result=await validateWindows([label,{...label,repo:"example/missed"},{...label,repo:"example/negative",expected:false}],new Date("2026-12-12"));
    assert.equal(result.tp,1);assert.equal(result.fn,1);assert.equal(result.tn,1);assert.equal(result.recall,0.5);
    await assert.rejects(validateWindows([label,label],new Date("2026-12-12")));
    const observation={channel:"上市企业公告",status:"ok" as const,evidence:[{channel:"上市企业公告",title:"液冷技术产品发布",at:"2026-12-15",url:"https://example.org/fact",reference:"公告"}]};
    const matched=matchOutcome("液冷技术",now,30,[observation,{channel:"投融资全景分析",status:"ok",evidence:[]}]);
    assert.equal(matched.status,"matched");assert.equal(matched.lead,120);
    assert.equal(matchOutcome("液冷技术",now,30,[observation]).status,"incomplete");
    await recordSourceEconomy(now);await economyList(50,0);
    const doc=unzipSync(reportWord("review <facts>",observation.evidence,2));
    assert.match(strFromU8(doc["word/document.xml"]!),/review &lt;facts&gt;/);
    assert.match(strFromU8(doc["word/document.xml"]!),/https:\/\/example.org\/fact/);
  } finally {
    if (prev===undefined) delete process.env.PATENT_PROJECTS_JSON;
    else process.env.PATENT_PROJECTS_JSON=prev;
  }
});

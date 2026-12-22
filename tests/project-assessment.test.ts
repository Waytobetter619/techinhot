import "./setup.ts";
import {test,after} from "node:test";
import assert from "node:assert/strict";
import {sql,closeDb} from "@aihot/backend/db";
import {config} from "@aihot/backend/config";
import {inspectSnapshot,shortlist,ground,maturity,judgment,type Candidate} from "@aihot/backend/research/project-assessment";
import {traces} from "@aihot/backend/research/traces";
import {evaluateProject} from "@aihot/backend/research/project-worker";
import {reviewFinding,stopRefresh} from "@aihot/backend/research/project-results";
import {originalEvidence} from "@aihot/backend/research/radar";

after(closeDb);
const repo="lab/gsq",sha="a".repeat(40);
const files=["README.md","train.py","requirements.txt","tests/test_input.py","LICENSE"];
const read=async(url:string)=>{
  assert.ok(url.includes(sha));
  if(url.includes("api.github.com"))return JSON.stringify({truncated:false,tree:files.map(path=>({path,mode:"100644",type:"blob",size:24}))});
  assert.ok(url.endsWith("README.md"));
  return "# Quantization for language models\npython train.py --dataset wikitext2";
};
const doc=(text:string,id="news"):Candidate=>({text,id,title:"测试"+id,source:"报道",url:"https://example.org/"+id,at:new Date().toISOString(),digest:"abc",direct:false});
const rank=(docs:Candidate[])=>shortlist(repo,"Low precision quantization for language models","",docs);

test("readiness requires pinned, complete manifests and distinguishes tests, commands and actual reproduction",async()=>{
  const quality=await inspectSnapshot(repo,sha,read);
  assert.equal(quality.count,5);
  assert.ok(quality.checks[3]?.url?.endsWith("/README.md#L2"));
  assert.equal(quality.checks[5]?.path,null);
  assert.match(quality.level,/评测条件/);
  await assert.rejects(inspectSnapshot("lab/..",sha,read));
  await assert.rejects(inspectSnapshot(repo,"HEAD",read));
  await assert.rejects(inspectSnapshot(repo,sha,async()=>JSON.stringify({truncated:true,tree:[]})));
});

test("bilingual recall excludes incidental text and explicit links; inference requires a verbatim span",()=>{
  const rows=rank([doc("语言模型采用了低比特量化","a"),doc("进入邮轮批量化生产","b"),{...doc("GSQ 模型量化","c"),direct:true}]);
  assert.deepEqual(rows.map(r=>r.id),["a"]);
  const output=judgment.parse({matches:[{index:0,relation:"project",quote:"语言模型采用了低比特量化",stage:"paid",reason:"方法相近"},null]});
  const [found]=ground(rows,output);
  assert.equal(found?.relation,"method");
  assert.equal(found?.stage,"mention");
  output.matches[0]!.quote="不存在的引文";
  assert.equal(ground(rows,output).length,0);
});
test("only stage-specific evidence counts; promotion, intent, denial and unrelated sales do not mean revenue",()=>{
  for(const [quote,stage] of [["GSQ 已签订合同","paid"],["GSQ 尚未签订合同","mention"],["GSQ 计划签订合同","mention"],["GSQ 项目获一万 Stars","mention"],["另一公司签订合同","mention"]]){
    const hits=rank([doc("GSQ 低精度量化 "+quote)]);
    const rows=ground(hits,judgment.parse({matches:[{index:0,relation:"project",quote,stage:"paid",reason:"核实阶段"}]}));
    assert.equal(rows[0]?.stage,stage);
    assert.match(maturity(rows).reviewed,/尚无/);
    assert.equal(maturity([{...rows[0]!,decision:"rejected"}]).inferred,"证据不足");
  }
});
test("assessments stay bound to the verified chain, report review, scheduled consent and current publications",async t=>{
  const old=process.env.COLLECT_ENABLED,models=config.modelCallsEnabled;
  process.env.COLLECT_ENABLED="true";config.modelCallsEnabled=false;
  t.after(()=>{config.modelCallsEnabled=models;if(old===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=old;});
  await sql`INSERT INTO sources(id,name,kind,config) VALUES ('arxiv-sanity','论文','external','{}'),('site','站点','rss','{}')`;
  for(const id of ["base","news"]){
    const url="https://example.org/"+id;
    const raw=id==="base"?{citations:{papers:["2401.01234"],repositories:[repo]}}:null;
    await sql`INSERT INTO articles(id,source_id,identity_key,title,url,raw,body_text,published_at,discovered_at,timeline_at)
      VALUES (${id},'site',${id},'报道',${url},${raw?sql.json(raw):null},'GSQ 低精度量化，原始未公开文本',now(),now(),now())`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
      VALUES(${id},'公开报道','site','news',${url},now(),now(),now(),now(),true,false,now())`;
  }
  await sql`INSERT INTO paper_github_alerts VALUES ('2401.01234',${repo},'Paper','2024-01-20',${sha},'2024-01-22',1,0,4,5,'2024-01-23')`;
  const get=async(visible=false)=>(await traces({id:"base",visible})).rows[0]?.chains[0];
  const origin=(await get())!.origin;
  const job={kind:"project" as const,origin,repo,actor:"test",auto:true};
  await assert.rejects(evaluateProject({...job,repo:"lab/wrong"},read),/失效/);
  await evaluateProject(job,read);
  const project=(await get())!.project!;
  assert.equal(project.findings.length,1);
  assert.ok(!JSON.stringify(await get(true)).includes("原始未公开文本"));
  const review={origin,repo,confirmed:true as const,decision:"accepted" as const,key:project.findings[0]!.key,revision:project.revision};
  assert.equal((await originalEvidence(origin,repo)).length,3);
  await reviewFinding(review,"test");
  assert.equal((await originalEvidence(origin,repo)).length,4);
  await assert.rejects(reviewFinding(review,"test"),/刷新/);
  await stopRefresh({origin,repo,confirmed:true,auto:false},"test");
  assert.ok((await evaluateProject({...job,scheduled:true},read)).skipped);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id='news'`;
  assert.equal((await originalEvidence(origin,repo)).length,3);
  assert.deepEqual((await get())?.project?.findings,[]);
});

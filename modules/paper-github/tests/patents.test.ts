import "../../../tests/setup.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { listSourceHub } from "@aihot/backend/admin/source-hub";
import { buildApp } from "../../../apps/api/src/app.ts";
import { githubActivity, scanPaperGithub } from "../signals.ts";
import { patentActivity } from "../patents.ts";

const f = JSON.parse(readFileSync(new URL("./open3d-patent.json",import.meta.url),"utf8"));
const now = new Date(f.asOf);
const catalog = { items:[{ name:"专利全景画像",id:"fixture-dataset" }] };
const page = (rows: string[][], more=false) => ({columns: f.fields.map((name: string) => ({name})),rows,has_next:more});
after(closeDb);

test("recorded Open3D patent and GitHub data trigger without a paper, through the Techin HTTP reader and unified inbox", async t => {
  process.env.PATENT_PROJECTS_JSON = JSON.stringify({[f.repo]:f.term});
  process.env.TECHIN_TOKEN = "local-fixture-token";
  const requests: unknown[] = [];
  const server = createServer(async (req,res) => {
    res.setHeader("content-type","application/json");
    if (req.headers.apikey !== process.env.TECHIN_TOKEN) { res.writeHead(401).end(); return; }
    if (req.url?.startsWith("/api/v1/datasets?")) { res.end(JSON.stringify(catalog)); return; }
    if (req.url !== "/api/v1/query/detail") { res.writeHead(404).end(); return; }
    let body=""; for await (const chunk of req) body+=chunk;
    requests.push(JSON.parse(body));
    res.end(JSON.stringify(page(f.rows)));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  process.env.TECHIN_BASE_URL="http://127.0.0.1:"+(server.address() as {port:number}).port;
  t.after(() => { server.close(); delete process.env.PATENT_PROJECTS_JSON; delete process.env.TECHIN_BASE_URL; delete process.env.TECHIN_TOKEN; });
  const github = (repo: string, asOf: Date) => githubActivity(repo,asOf,async url => {
    const request = new URL(url);
    assert.equal(request.pathname,"/repos/isl-org/open3d/commits");
    assert.equal(request.searchParams.get("since"),"2026-07-01T00:00:00.000Z");
    const body = Buffer.from(JSON.stringify(f.commits.map((c: {sha:string;date:string}) => ({sha:c.sha,commit:{committer:{date:c.date}}}))));
    return {status:200,body,text:()=>body.toString(),headers:new Headers(),url,truncated:false};
  });
  const concurrent = await Promise.all([scanPaperGithub(now,github),scanPaperGithub(now,github)]);
  assert.equal(concurrent.reduce((sum,r)=>sum+r.created,0),1);
  assert.deepEqual(requests[0], {dataset_id:"fixture-dataset",fields:f.fields,filters:[
    {field:"patent_title",op:"like",value:"%Open3D%"},{field:"public_announcement_date",op:"between",value:["2026-07-01","2026-08-05"]}],
    sorts:[{field:"public_announcement_date",order:"asc"},{field:"public_announcement_number",order:"asc"}],page:{page:1,page_size:50}});
  const {rows} = await listSourceHub("cross-channel",{});
  assert.equal(rows.length,1);
  const r=rows[0];
  assert.deepEqual([r.repo,r.publication,r.patent_date,r.paper_id,r.commit_sha], [f.repo,"CN122492795A","2026-07-31",null,"f564173db2d49aaa9c9d7244b7244df26e5a51e7"]);
  assert.deepEqual([r.patents_7d,r.patents_prior_28d,r.commits_7d,r.commits_prior_28d],[1,0,9,7]);
  assert.equal((await listSourceHub("paper-github",{})).rows.length,0);
  const app=await buildApp();
  t.after(()=>app.close());
  assert.equal((await app.inject({url:"/api/admin/source-hub/cross-channel"})).statusCode,401);
});

test("scan needs two channels, accepts a patent and paper during a GitHub outage, and retains all three when available", async t => {
  const repo="lab/vision";
  process.env.PATENT_PROJECTS_JSON=JSON.stringify({[repo]:"LabVision"});
  t.after(()=>{delete process.env.PATENT_PROJECTS_JSON;});
  const sample={publication:"CN1234567A",application:"CN12345",date:"2026-08-04",title:"LabVision"};
  const readPatent=async()=>({recent:[sample],prior:0});
  const missing=async()=>{throw new Error("GitHub unavailable");};
  assert.equal((await scanPaperGithub(now,missing,readPatent)).created,0);
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES ('arxiv-sanity','论文','external','T1','isolated') ON CONFLICT DO NOTHING`;
  await upsertMaterial({sourceId:"arxiv-sanity",url:"https://arxiv.org/abs/2608.00001",title:"LabVision",bodyText:"https://github.com/lab/vision",
    publishedAt:now,discoveredAt:now,via:"ingest"});
  const next=new Date(+now+6*3600_000);
  assert.equal((await scanPaperGithub(next,missing,readPatent)).created,1);
  const [pair]=await sql`SELECT * FROM patent_signal_alerts WHERE repo=${repo}`;
  assert.equal(pair.paper_id,"2608.00001"); assert.equal(pair.commits_7d,null);
  const github=async()=>({complete:true,commits:[{sha:"b".repeat(40),at:now}]});
  const third=new Date(+next+6*3600_000);
  const another={...sample,application:"CN67890",publication:"CN9876543A"};
  await scanPaperGithub(third,github,async()=>({recent:[sample,another],prior:0}));
  const [three]=await sql`SELECT * FROM patent_signal_alerts WHERE application=${another.application}`;
  assert.equal(three.paper_id,pair.paper_id); assert.equal(three.commit_sha,"b".repeat(40));
  assert.equal((await sql`SELECT * FROM patent_signal_alerts WHERE repo=${repo}`).length,2);
});

test("patent window deduplicates applications across pages and windows; similar titles, missing pages and future dates do not qualify", async()=>{
  const first=["CN100A","2026-07-10","Open3D", "CN01.2"];
  const newer=["CN100B","2026-08-01","Open3D","CN012"];
  let calls=0;
  const data=await patentActivity("Open3D",now,async (_path,body)=>{
    if (!body) return catalog;
    calls++;
    return calls===1 ? page([first],true) : page([newer,...f.rows,...f.rows,["CN111A","2026-08-01","Open3DPlus","CN03"],["CN112A","2026-08-10","Open3D","CN04"]]);
  });
  assert.equal(data.prior,1); assert.equal(data.recent.length,1);
  await assert.rejects(patentActivity("Open3D",now,async (_path,body)=>body ? page([],true):catalog),/Incomplete/);
  await assert.rejects(patentActivity("Open3D",now,async (_path,body)=>body ? page([first],true):catalog),/500/);
});

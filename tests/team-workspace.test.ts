import {gate,stub} from "./setup.ts";
import assert from "node:assert/strict";
import {test,after} from "node:test";
import {randomUUID} from "node:crypto";
import {ADMIN} from "@aihot/site";
import Fastify from "fastify";
import {buildApp} from "../apps/api/src/app.ts";
import {registerTeams} from "../apps/api/src/routes/teams.ts";
import {config} from "@aihot/backend/config";
import {sql,closeDb} from "@aihot/backend/db";
import {passwordLogin,SESSION_COOKIE} from "@aihot/backend/admin/auth";
import {createResearch,type ResearchJob} from "@aihot/backend/research/reports";
import {getBoss,QUEUES,stopBoss} from "@aihot/backend/jobs/queue";
import {sourceEvidence} from "@aihot/backend/teams/workspace";
import {teamBilling,teamBalance,TeamBudgetError} from "@aihot/backend/teams/budget";
import {paidRequest,ProviderRejectedError} from "@aihot/backend/providers/receipts";

const app=await buildApp();
if (!ADMIN) registerTeams(app);
config.devAdmin=null;
config.adminPassword="team-integration-example-password";
const login=await passwordLogin(config.adminPassword,"/admin","fixture");
const cookie=SESSION_COOKIE+"="+login.token;
const csrf=(await app.inject({url:"/api/admin/me",headers:{cookie}})).json().csrf;
const admin={cookie,"x-csrf-token":csrf};
type Method="GET"|"POST"|"PATCH"|"DELETE";
function req(headers:Record<string,string>,url:string,method:Method="GET",payload?:Record<string,unknown>){
  return app.inject({method,url,headers,payload});
}
async function createTeam(name:string,monthly_tokens:number) {
  const r=await req(admin,"/api/admin/teams","POST",{name,monthly_tokens});
  assert.equal(r.statusCode,200,r.body);
  const id=r.json().id as string;
  const member=await req(admin,"/api/admin/teams/"+id+"/members","POST",{name:name+"成员",role:"editor"});
  assert.equal(member.statusCode,200,member.body);
  return {id,memberId:member.json().id as string,headers:{authorization:"Bearer "+member.json().token}};
}
after(async()=>{await app.close();await stopBoss();await closeDb();});

test("every team workspace and provisioning endpoint requires authentication",async()=>{
  const server=Fastify(),routes:{method:Method;url:string}[]=[];
  server.addHook("onRoute",route=>{
    if (typeof route.method==="string" && route.method!=="HEAD") routes.push({method:route.method as Method,url:route.url.replace(/:\\w+/g,randomUUID())});
  });
  registerTeams(server);
  try {
    assert.ok(routes.length>0);
    for (const route of routes) assert.equal((await server.inject(route)).statusCode,401,route.method+" "+route.url);
  } finally {await server.close();}
});

test("two team sessions isolate subscriptions, jobs, report revisions, exports and edition copies",async()=>{
  const a=await createTeam("甲",8000),b=await createTeam("乙",8000);
  assert.equal((await req(a.headers,"/api/admin/teams")).statusCode,401);
  assert.equal((await req(admin,"/api/team")).statusCode,401);
  const create=async(t:typeof a)=>req(t.headers,"/api/team/sources","POST",{name:"信源"+t.id,url:"https://example.org/feed"});
  const sa=(await create(a)).json().id,sb=(await create(b)).json().id;
  assert.ok(sa && sb && sa!==sb);
  for (const [owner,other,ours,theirs] of [[a,b,sa,sb],[b,a,sb,sa]] as const){
    assert.deepEqual((await req(owner.headers,"/api/team/sources")).json().map((r:{id:string})=>r.id),[ours]);
    assert.equal((await req(owner.headers,"/api/team/sources/"+theirs,"DELETE")).statusCode,404);
    assert.equal((await req(owner.headers,"/api/team/research","POST",{topic:"科技项目",sourceIds:[theirs]})).statusCode,404);
    assert.equal((await req(owner.headers,"/api/team/research","POST",{topic:"科技项目",teamId:other.id})).statusCode,400);
  }
  const feed=async()=>({url:"https://example.org/feed",html:"<rss><channel><item><title>私有样本</title><link>https://example.org/item</link></item></channel></rss>"});
  const ownSample=await sourceEvidence(a.id,[sa],new Date(),feed);
  assert.equal(ownSample[0]?.evidence[0]?.title,"私有样本");
  await assert.rejects(sourceEvidence(b.id,[sa],new Date(),feed),/所选信源/);
  const providers={techinTimeline:async()=>[],publicSignals:async()=>[]};
  async function report(t:typeof a) {
    const submitted=await req(t.headers,"/api/team/research","POST",{topic:"测试"+t.id});
    assert.equal(submitted.statusCode,202,submitted.body);
    const {jobId,id}=submitted.json();
    const job=await (await getBoss()).getJobById<ResearchJob>(QUEUES.inspectSource,jobId);
    assert.ok(job,JSON.stringify(submitted.json()));
    await createResearch(job.data,new Date(),providers);
    return {id,jobId};
  }
  const ar=await report(a),br=await report(b);
  for(const [owner,other,ours,theirs] of [[a,b,ar,br],[b,a,br,ar]] as const) {
    const read=await req(owner.headers,"/api/team/reports/"+ours.id);
    assert.equal(read.statusCode,200);assert.match(read.headers["cache-control"] as string,/no-store/);
    assert.deepEqual((await req(owner.headers,"/api/team/reports")).json().map((r:{id:string})=>r.id),[ours.id]);
    assert.equal((await req(owner.headers,"/api/team/jobs/"+ours.jobId)).statusCode,200);
    assert.equal((await req(other.headers,"/api/team/jobs/"+ours.jobId)).statusCode,404);
    assert.equal((await req(owner.headers,"/api/team/reports/"+theirs.id)).statusCode,404);
    assert.equal((await req(owner.headers,"/api/team/reports/"+theirs.id+"/word/1")).statusCode,404);
    const revision={body:"内部研究",note:"本组批注",version:1};
    assert.equal((await req(owner.headers,"/api/team/reports/"+theirs.id+"/revisions","POST",revision)).statusCode,404);
    assert.equal((await req(owner.headers,"/api/team/reports/"+ours.id+"/revisions","POST",revision)).statusCode,200);
    assert.equal((await req(owner.headers,"/api/team/compare","POST",{left:ours.id,right:theirs.id})).statusCode,404);
    if (ADMIN) assert.equal((await req(admin,"/api/admin/research/"+ours.id)).statusCode,404);
  }
  const content={kind:"weekly",title:"公共周报",overview:"测试",themes:[]};
  await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at) VALUES('weekly','2026-W01',now(),now(),${sql.json(content)},now())`;
  const edition=(t:typeof a)=>req(t.headers,"/api/team/editions","POST",{kind:"weekly",key:"2026-W01"});
  const copies=await Promise.all([edition(a),edition(b),edition(a)]);
  assert.ok(copies.every(r=>r.statusCode===200));
  assert.equal(copies[0].json().id,copies[2].json().id);assert.notEqual(copies[0].json().id,copies[1].json().id);
  const member=(await req(admin,"/api/admin/teams/"+a.id+"/members","POST",{name:"观察",role:"reader"})).json();
  const reader={authorization:"Bearer "+member.token};
  assert.equal((await req(reader,"/api/team/reports/"+ar.id)).statusCode,200);
  assert.equal((await req(reader,"/api/team/reports/"+br.id)).statusCode,404);
  assert.equal((await req(reader,"/api/team/sources","POST",{name:"不应创建",url:"https://example.org/2"})).statusCode,403);
  await req(admin,"/api/admin/teams/"+a.id+"/members/"+member.id,"DELETE");
  assert.equal((await req(reader,"/api/team")).statusCode,401);
});

test("team-paid research blocks a concurrent request before the model, reuses replies and isolates the second team's allowance",async()=>{
  const a=await createTeam("甲预算",4096),b=await createTeam("乙预算",8192);
  const arrived=gate(),resume=gate();
  const local=await stub(async hit=>{if(hit===1){arrived.open();await resume.promise;}
    return {choices:[{message:{content:'{"findings":[]}'}}],usage:{total_tokens:4096}};});
  process.env.LLM_BASE_URL=local.url;process.env.LLM_API_KEY="fixture";process.env.LLM_MODEL="team-model";
  process.env.RESEARCH_ANALYSIS_ENABLED="true";process.env.TEAM_MODEL_TOKEN_CEILINGS='{"llm/team-model":4096}';
  const providers={techinTimeline:async()=>[],publicSignals:async()=>[{channel:"样本",status:"ok" as const,evidence:[
    {channel:"样本",at:new Date().toISOString(),title:"可核验样本",reference:"1",url:"https://example.org/fact"}]}]};
  const run=(t:typeof a,id:string)=>createResearch({kind:"research",topic:"团队预算",id,actor:"成员",team:{id:t.id,memberId:t.memberId,sourceIds:[]}},new Date(),providers);
  try {
    const id=randomUUID(),first=run(a,id);
    try {
      await Promise.race([arrived.promise,first.then(()=>{throw Error("模型请求应等待");})]);
      assert.equal((await teamBalance(a.id)).held,4096);
      await assert.rejects(run(a,randomUUID()),TeamBudgetError);
      assert.equal(local.hits(),1);
    } finally {resume.open();}
    await first;await run(a,id);
    assert.equal(local.hits(),1);
    assert.equal((await req(a.headers,"/api/team/research","POST",{topic:"再来一次"})).statusCode,429);
    await run(b,randomUUID());assert.equal(local.hits(),2);
    const balance=(await req(b.headers,"/api/team")).json().budget;
    assert.equal(balance.remaining,4096);assert.equal(balance.spent,4096);assert.equal(balance.held,0);
    assert.equal((await teamBalance(a.id)).remaining,0);
    assert.equal((await req(b.headers,"/api/admin/teams/"+a.id,"PATCH",{monthly_tokens:9000})).statusCode,401);
    const raised=await req(admin,"/api/admin/teams/"+a.id,"PATCH",{monthly_tokens:8192});
    assert.equal(raised.json().remaining,4096);
    await run(a,randomUUID());assert.equal(local.hits(),3);
  } finally {resume.open();await local.close();delete process.env.RESEARCH_ANALYSIS_ENABLED;}
});

test("team billing separates cached paid results, charges the originating UTC month and retains uncertain usage",async()=>{
  const a=await createTeam("账本甲",300),b=await createTeam("账本乙",300);
  process.env.TEAM_MODEL_TOKEN_CEILINGS='{"test/unit":100}';
  const run=(t:typeof a,key:string,fn:Parameters<typeof paidRequest>[1])=>teamBilling.run(t.id,()=>paidRequest({service:"test",model:"unit",purpose:"test",identity:{key}},fn));
  let hits=0;const accepted=async()=>{hits++;return {response:"ok",usage:{total_tokens:40}};};
  await run(a,"same",accepted);await run(a,"same",accepted);await run(b,"same",accepted);
  assert.equal(hits,2);assert.equal((await teamBalance(a.id)).spent,40);
  await assert.rejects(run(a,"refused",async()=>{throw new ProviderRejectedError("refused",400,false);}));
  assert.equal((await teamBalance(a.id)).held,0);
  await assert.rejects(run(a,"timeout",async()=>{throw Error("timeout");}));
  await run(a,"missing",async()=>({response:"ok"}));assert.equal((await teamBalance(a.id)).held,200);
  await assert.rejects(run(a,"overflow",accepted),TeamBudgetError);assert.equal(hits,2);
  await sql`UPDATE team_token_attempts SET month=(month-interval '1 month')::date WHERE team_id=${a.id}`;
  assert.equal((await teamBalance(a.id)).remaining,300);
  await run(a,"new month",accepted);assert.equal((await teamBalance(a.id)).spent,40);
});

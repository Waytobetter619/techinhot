import {dueDeliveries,nextDelivery} from "@aihot/backend/teams/delivery";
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
import {scheduleDiscovery} from "@aihot/backend/teams/candidates";
import {inspectAddress} from "@aihot/backend/teams/intake";
import {collectWatch,confirm} from "@aihot/backend/teams/monitors";
import {rankEvidence} from "@aihot/backend/teams/deep-research";
import {titleTargets} from "@aihot/backend/teams/knowledge-index";
import {investigate,knowledgeBody,searchResults,visibleMatches} from "@aihot/backend/teams/discovery";
import {sourceEvidence} from "@aihot/backend/teams/workspace";
import {teamBilling,teamBalance,TeamBudgetError} from "@aihot/backend/teams/budget";
import {paidRequest,ProviderRejectedError} from "@aihot/backend/providers/receipts";

test("short title lookup reserves chunk space without expanding document scope",()=>{
  assert.deepEqual(JSON.parse(knowledgeBody("AWS",[])),{query_text:"AWS",match_count:10});
  const ids=["a","b","c","d","e","f"];
  const body=JSON.parse(knowledgeBody("AWS",ids));
  assert.deepEqual(body,{query_text:"AWS",match_count:30,knowledge_ids:ids,vector_threshold:0,keyword_threshold:0});
  const chunks=ids.flatMap(knowledge_id=>[1,2,3].map(i=>({knowledge_id,id:knowledge_id+i,
    knowledge_title:"AWS",content:"AWS SDK"})));
  const matches=searchResults("weknora",{success:true,data:chunks.slice(0,body.match_count)},"AWS");
  assert.deepEqual(matches.map(x=>"document" in x&&x.document),ids);
});

const app=await buildApp();
if (!ADMIN) registerTeams(app);
config.devAdmin=null;
config.adminPassword=randomUUID();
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
  const member=await provision(id,name+"成员","editor");
  return {id,memberId:member.id,headers:{authorization:"Bearer "+member.token}};
}
async function provision(id:string,name:string,role:"reader"|"editor"){
  const username=randomUUID(),password=randomUUID();
  const member=await req(admin,"/api/admin/teams/"+id+"/members","POST",{name,role,username,password});
  assert.equal(member.statusCode,200,member.body);
  assert.equal(member.json().token,undefined);
  assert.equal(member.json().password_hash,undefined);
  const signed=await req({},"/api/team/login","POST",{username:username.toUpperCase(),password});
  assert.equal(signed.statusCode,200,signed.body);
  assert.equal(signed.json().account.role,role);
  return {...member.json(),token:signed.json().token};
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
    for (const route of routes) {
      const status=route.url==="/api/team/login"?400:route.url==="/api/team/logout"?200:401;
      assert.equal((await server.inject(route)).statusCode,status,route.method+" "+route.url);
    }
  } finally {await server.close();}
});

test("legacy member upgrade, reset, sign-out and revocation preserve membership boundaries",async()=>{
  const a=await createTeam(randomUUID(),100),id=a.memberId;
  const path="/api/admin/teams/"+a.id+"/members/"+id;
  const login=(password:string)=>req({},"/api/team/login","POST",{username:id,password});
  await sql`UPDATE team_members SET username=NULL,password_hash=NULL WHERE id=${id}`;
  const password=randomUUID();
  assert.equal((await req(admin,path,"PATCH",{password,username:id})).statusCode,200);
  assert.equal((await req(a.headers,"/api/team")).statusCode,401);
  assert.equal((await login("wrong-pass")).statusCode,401);
  const result=await login(password);
  assert.equal(result.statusCode,200);
  const headers={authorization:"Bearer "+result.json().token};
  assert.equal((await req(headers,"/api/team")).statusCode,200);
  assert.equal((await req(headers,"/api/team/logout","POST")).statusCode,200);
  assert.equal((await req(headers,"/api/team")).statusCode,401);
  await req(admin,path,"DELETE");
  assert.equal((await req(admin,path,"PATCH",{password})).statusCode,404);
  assert.equal((await login(password)).statusCode,401);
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
  const member=await provision(a.id,"观察","reader");
  const reader={authorization:"Bearer "+member.token};
  assert.equal((await req(reader,"/api/team/reports/"+ar.id)).statusCode,200);
  assert.equal((await req(reader,"/api/team/reports/"+br.id)).statusCode,404);
  assert.equal((await req(reader,"/api/team/sources","POST",{name:"不应创建",url:"https://example.org/2"})).statusCode,403);
  await req(admin,"/api/admin/teams/"+a.id+"/members/"+member.id,"DELETE");
  assert.equal((await req(reader,"/api/team")).statusCode,401);
});

test("source tags deliver future eligible publications only, withdrawal applies to existing watches",async()=>{
  const a=await createTeam("甲信源池",10),b=await createTeam("乙信源池",10);
  const id="pool-example";
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'公开机构','rss','{"feedUrl":"https://example.org/public"}')`;
  const tagged=await req(admin,"/api/admin/pool","PATCH",{id,industries:["新能源"],topics:["新材料","新材料"]});
  assert.equal(tagged.statusCode,200,tagged.body);
  assert.deepEqual(tagged.json().topics,["新材料"]);
  const pool=await req(a.headers,"/api/team/pool");
  assert.equal(pool.statusCode,200,pool.body);
  assert.ok(!pool.body.includes("feedUrl"));
  const watch=await req(a.headers,"/api/team/watches","POST",{kind:"topic",value:"新能源"});
  assert.equal(watch.statusCode,200,watch.body);
  assert.equal((await req(b.headers,"/api/team/watches/"+watch.json().id,"DELETE")).statusCode,404);
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,published_at)
    VALUES(${id},${id},${id},'https://example.org/p','公告',now(),now(),now())`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
    VALUES(${id},'新公告',${id},'news','https://example.org/p',now(),now(),now(),now(),true,true,now()+interval '1 hour')`;
  const read=async(t:typeof a)=>{const r=await req(t.headers,"/api/team/stream");assert.equal(r.statusCode,200,r.body);return r.json().items;};
  assert.deepEqual(await read(a),[]);
  const pulse=async(t:typeof a)=>(await req(t.headers,"/api/team/pulse")).json();
  const report=async()=>{const r=await req(a.headers,"/api/team/source-report");assert.equal(r.statusCode,200,r.body);return r.json();};
  assert.equal((await report()).rows[0].alert,"主题缺口");
  assert.equal((await report()).coverage.find((r:{tag:string})=>r.tag==="新能源").articles,0);
  assert.equal((await pulse(a)).week,0);
  assert.equal((await req({},"/api/site/pulse")).json().week,0);
  // Postgres timestamps have finer precision than the application's JS clock.
  await sql`UPDATE publications SET visible_after=now()-interval '1 second' WHERE article_id=${id}`;
  assert.equal((await read(a))[0].title,"新公告");
  assert.equal((await report()).rows[0].publishers,1);
  assert.equal((await report()).coverage.find((r:{tag:string})=>r.tag==="新能源").articles,1);
  assert.equal((await pulse(a)).hours.at(-1),1);
  assert.equal((await pulse(b)).week,0);
  assert.equal((await req({},"/api/site/pulse")).json().latest[0].title,"新公告");
  assert.deepEqual(await read(b),[]);
  const old=process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED="true";
  try {
    const submit=await req(a.headers,"/api/team/investigations","POST",{kind:"preview",url:"https://example.org/public"});
    assert.equal(submit.statusCode,202,submit.body);
    const path="/api/team/investigations/"+submit.json().id;
    const boss=await getBoss();
    const [job]=await boss.fetch<Parameters<typeof investigate>[0]>(QUEUES.investigate);
    assert.ok(job);
    await boss.complete(QUEUES.investigate,job.id,await investigate(job.data));
    assert.equal((await req(b.headers,path)).statusCode,404);
    assert.equal((await req(b.headers,path+"/confirm","POST")).statusCode,404);
    const result=await req(a.headers,path);
    assert.equal(result.json().result.sourceId,id,result.body);
    assert.equal((await req(a.headers,path+"/confirm","POST")).statusCode,200);
    assert.equal((await req(a.headers,"/api/team/watches")).json().length,2);
    const filtered=await investigate({kind:"preview",member:b.memberId,team:b.id,url:"https://example.org/public",intent:"只看公告，排除培训"});
    assert.ok("sourceId" in filtered);
    assert.equal(filtered.matched,1);
    const sub=await confirm(b.memberId,"https://example.org/public",filtered);
    assert.ok(sub);
    assert.equal((await read(b)).length,1);
    const watch=(await req(b.headers,"/api/team/watches")).json()[0];
    assert.deepEqual(watch.terms,["公告"]);
    assert.equal(watch.kind,"source");assert.equal(watch.next_run,null);
    await sql`UPDATE publications SET title='培训公告' WHERE article_id=${id}`;
    assert.equal((await read(b)).length,0);
    assert.ok((await read(a)).length);
    await sql`UPDATE publications SET title='最新公告' WHERE article_id=${id}`;
    assert.equal((await read(b)).length,1);
  } finally {
    if(old===undefined) delete process.env.COLLECT_ENABLED; else process.env.COLLECT_ENABLED=old;
  }
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  assert.deepEqual(await read(a),[]);
  assert.deepEqual(await read(b),[]);
});

test("trial never subscribes, confirmation ingests beyond sample, refresh only appends changes and sharing is explicit",async()=>{
  const a=await createTeam("关注甲",100),b=await createTeam("关注乙",100);
  const url="https://example.org/news";
  const xml=(suffix="")=>"<rss><channel><title>产业观察</title>"+Array.from({length:7},(_,i)=>
    "<item><title>固态电池"+(i===6?"招聘":i)+"</title><link>https://example.org/p/"+i+"</link><description>新进展"+(i===4?suffix:"")+"</description><pubDate>2026-06-01T00:00:00Z</pubDate></item>").join("")+"</channel></rss>";
  const page=async()=>({url,html:xml()});
  const trial=await inspectAddress({url,intent:"只看固态电池，排除招聘"},page,false);
  assert.equal(trial.samples.length,3);assert.equal(trial.matched,6);
  assert.deepEqual((await req(a.headers,"/api/team/watches")).json(),[]);
  const id=(await confirm(a.memberId,url,trial))!.id;
  assert.equal((await confirm(a.memberId,url,trial))!.id,id);
  assert.deepEqual(await collectWatch(id,page),{changed:6});
  const due=()=>sql`UPDATE member_watches SET next_run=now() WHERE id=${id}`;
  await due();assert.deepEqual(await collectWatch(id,page),{changed:0});
  await due();assert.deepEqual(await collectWatch(id,async()=>({url,html:xml("更正")})),{changed:1});
  await due();assert.deepEqual(await collectWatch(id,async()=>({url,html:""})),{failed:true});
  const stream=await req(a.headers,"/api/team/stream");
  assert.equal(stream.statusCode,200,stream.body);
  assert.equal(stream.json().items.length,6);
  assert.equal(stream.json().items.filter((r:{revision:number})=>r.revision===2).length,1);
  const base="/api/team/watches/"+id;
  const note={body:"跟进量产",version:0};
  assert.equal((await req(a.headers,base+"/notes","POST",note)).statusCode,200);
  assert.equal((await req(a.headers,base+"/notes","POST",note)).statusCode,409);
  assert.equal((await req(a.headers,base+"/history")).json().corrections.length,1);
  assert.equal((await req(b.headers,base+"/history")).statusCode,404);
  const other=await provision(a.id,"另一成员","editor");
  const colleague={authorization:"Bearer "+other.token};
  assert.deepEqual((await req(colleague,"/api/team/stream")).json().items,[]);
  assert.equal((await req(colleague,base+"/share","POST")).statusCode,404);
  await assert.rejects(sourceEvidence(a.id,[id],new Date()),/所选信源/);
  assert.equal((await req(a.headers,base+"/share","POST")).statusCode,200);
  assert.equal((await sourceEvidence(a.id,[id],new Date()))[0]?.evidence.length,6);
  await assert.rejects(sourceEvidence(b.id,[id],new Date()),/所选信源/);
  assert.equal((await req(a.headers,base,"DELETE")).statusCode,200);
  assert.equal((await sql`SELECT 1 FROM watch_evidence WHERE watch_id=${id}`).length,0);
});

test("alternate feeds, HTML lists, page changes and provider contracts use actual returned text",async()=>{
  const url="https://example.org/news";
  const trial=(html:string)=>inspectAddress({url,intent:""},async u=>({url:u,html:u===url?html:
    '<feed><entry><title>更新动态</title><link href="/hello"/></entry></feed>'}),false);
  assert.equal((await trial('<link rel="alternate" type="application/atom+xml" href="/feed">')).plan.target,"https://example.org/feed");
  assert.equal((await trial('<article><a href="/notice">投资项目公告</a></article>')).plan.mode,"list");
  assert.equal((await trial("<main>Research and development update</main>")).plan.mode,"page");
  assert.equal(searchResults("yuanbao",{Response:{Pages:["bad",JSON.stringify({url,title:"研报",passage:"材料"})]}})[0]?.excerpt,"材料");
  const chunks=Array.from({length:12},(_,i)=>({id:"c"+i,knowledge_id:"d"+i,content:"普通片段"}));
  const tail={id:"relevant",knowledge_id:"gsq",content:"GSQ 量化方法"};
  const matched=searchResults("weknora",{success:true,data:[...chunks,tail,tail]},"GSQ 量化方法");
  assert.equal(matched[0]?.excerpt,tail.content);
  assert.equal(matched.length,13);
  const lookup=(query:string)=>searchResults("weknora",{success:true,data:[
    {...tail,content:"OpenAI retail / MyGSQ2"},
    {...tail,id:"real",content:"AI 与ＧＳＱ"},
    {...tail,id:"doc",knowledge_id:"paper",knowledge_title:"Datasette Edit 发布",content:"SQLite"}
  ]},query);
  assert.deepEqual(lookup("AI").map(h=>"chunk" in h&&h.chunk),["real"]);
  assert.deepEqual(lookup("gsq").map(h=>"chunk" in h&&h.chunk),["real"]);
  assert.deepEqual(lookup("Datasette Edit").map(h=>"chunk" in h&&h.chunk),["doc"]);
  assert.deepEqual(lookup("Datase"),[]);
  const doc={key:"article",channel:"资讯原文",at:"2026-01-01",url,title:"OpenAI",source:"news",
    body:"OpenAI published an update on retail demand.",entities:["OpenAI"],version:"1"};
  assert.equal(rankEvidence([doc],["ai"]).length,0);
  assert.equal(rankEvidence([doc],["openai"])[0]?.quote,doc.body);
  assert.equal(searchResults("weknora",{success:true,data:[{content:"可检索片段"}]})[0]?.excerpt,"可检索片段");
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

import {createServer} from "node:http";
import {assessTeams} from "@aihot/backend/teams/knowledge";
import {syncKnowledge} from "@aihot/backend/teams/knowledge-sync";

test("public graph tracks corrections, team decisions, lost acknowledgements and withdrawal",async t=>{
  const a=await createTeam("图谱",100),b=await createTeam("其他图谱",100);
  const base="/api/team/knowledge";
  const settings={WEKNORA_SYNC_TEAM:a.id,WEKNORA_SYNC_KEY:"writer",
    WEKNORA_TEAM_BINDINGS:JSON.stringify({[a.id]:{origin:"relay",kb:"test",key:"read"}}),COLLECT_ENABLED:"true"};
  for(const [key,value] of Object.entries(settings)){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const socket="/tmp/th-"+randomUUID()+".sock";
  const remote=new Map<string,{id:string;title:string;type:string;knowledge_base_id:string;parse_status:string}>();
  let creates=0,updates=0,deletes=0,leaked=false;
  const service=createServer(async(req,res)=>{
    if(req.headers["x-api-key"]!=="writer"){res.writeHead(403).end();return;}
    const url=new URL(req.url!,"http://localhost");
    const id=url.pathname.split("/").pop()!;
    let data:unknown;
    if(req.method==="GET")data=[...remote.values()].filter(d=>d.title.startsWith(url.searchParams.get("keyword")!));
    else if(req.method==="DELETE"){assert.ok(remote.delete(id));deletes++;data={task_id:"d"};}
    else {
      let body="";for await(const chunk of req)body+=chunk;
      if(body.includes("私人")||body.includes("未公开"))leaked=true;
      const key=req.method==="POST"?randomUUID():id;
      if(req.method==="POST")creates++;else{assert.ok(remote.has(id));updates++;}
      const doc={id:key,title:JSON.parse(body).title,type:"manual",knowledge_base_id:"test",parse_status:"completed"};
      remote.set(key,doc);data=doc;
      if(creates===1&&!updates){res.destroy();return;}
    }
    res.end(JSON.stringify({success:true,data}));
  });
  await new Promise<void>(resolve=>service.listen(socket,resolve));t.after(()=>{service.close();});
  for(const [i,title] of ["电池芯片预计量产","电池芯片研发报告","未公开"].entries()){
    const id="kg"+i,url="https://"+id+".example.org/n";
    await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},${id},'rss','{}')`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,body_text,discovered_at,timeline_at,published_at)
      VALUES(${id},${id},${id},${url},${title},'私人',now(),now(),now())`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after,tags)
      VALUES(${id},${title},${id},'news',${url},now(),now(),now(),now(),${i!==2},false,now(),ARRAY['芯片','算力'])`;
  }
  // Local assessment must not depend on a single designated export tenant.
  delete process.env.WEKNORA_TEAM_BINDINGS;
  delete process.env.WEKNORA_SYNC_TEAM;
  delete process.env.WEKNORA_SYNC_KEY;
  await assessTeams();
  const offlineA=(await req(a.headers,base)).json(),offlineB=(await req(b.headers,base)).json();
  assert.ok(offlineA.nodes[0].id && offlineB.nodes[0].id);
  assert.notEqual(offlineA.nodes[0].id,offlineB.nodes[0].id);
  assert.deepEqual(offlineA.counts,[]);
  assert.equal(await syncKnowledge(socket),undefined);
  Object.assign(process.env,settings);
  const run=async()=>{
    await assessTeams();
    await sql`UPDATE knowledge_exports SET due_at=now() WHERE team_id=${a.id}`;
    return syncKnowledge(socket);
  };
  await assert.rejects(run(),/等待重试/);
  await run();await run();
  assert.equal(creates,2);assert.equal(updates,0);assert.equal(leaked,false);
  const board=async()=> (await req(a.headers,base)).json();
  const data=await board(),node=data.nodes[0];
  assert.equal(node.docs.length,2);assert.equal(node.level,"多源线索");assert.equal(node.links[0].count,2);
  assert.equal(data.counts[0].state,"ready");
  const hits=[...remote.values()].map(d=>({title:d.title,url:null,excerpt:"摘要",date:""}));
  assert.equal((await visibleMatches(a.id,"test",hits)).length,2);
  assert.equal((await visibleMatches(b.id,"test",hits)).length,0);
  assert.equal((await titleTargets(a.id,"test","电池芯片")).length,2);
  assert.deepEqual(await titleTargets(b.id,"test","电池芯片"),[]);
  const first=[...remote.values()][0]!;
  const located={...hits[0],document:first.id,chunk:"chunk-a"};
  const scoped=await visibleMatches(a.id,"test",[located],true);
  assert.equal(scoped.length,1);
  assert.ok(scoped[0]!.url?.startsWith("https://kg"));
  assert.deepEqual(await visibleMatches(b.id,"test",[located],true),[]);
  assert.deepEqual(await visibleMatches(a.id,"test",[{...located,document:"wrong"}],true),[]);
  assert.deepEqual(await visibleMatches(a.id,"test",[{...located,title:"unmanaged"}],true),[]);
  assert.deepEqual(await visibleMatches(a.id,"test",[{...located,title:"其他私有文档",document:"unknown"}],true),[]);
  const feedback={id:node.id,decision:"确认"};
  assert.equal((await req(b.headers,base+"/review","POST",feedback)).statusCode,404);
  const reader=await provision(a.id,"只读","reader");
  assert.equal((await req({authorization:"Bearer "+reader.token},base+"/review","POST",feedback)).statusCode,403);
  assert.equal((await req(a.headers,base+"/review","POST",feedback)).statusCode,200);
  assert.equal((await board()).nodes[0].decision,"确认");
  assert.ok(!(await req(b.headers,base)).body.includes("确认"));
  await sql`UPDATE publications SET title='芯片量产延期' WHERE article_id='kg0'`;
  assert.deepEqual(await titleTargets(a.id,'test','量产'),[]);
  assert.equal((await req(a.headers,base+"/review","POST",feedback)).statusCode,409);
  await run();assert.equal(updates,1);
  const revised=(await board()).nodes[0];
  assert.equal(revised.docs.find((d:{id:string})=>d.id==="kg0").change,"修订");
  assert.ok(!JSON.stringify(revised.history).includes("digest"));
  assert.equal(revised.level,"优先复核");assert.equal(revised.history[0].decision,"确认");assert.equal(revised.decision,null);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id='kg0'`;
  assert.deepEqual(await titleTargets(a.id,'test','延期'),[]);
  assert.equal((await board()).nodes.length,0);
  assert.equal((await visibleMatches(a.id,"test",hits)).length,1);
  await run();await run();
  assert.equal(deletes,1);assert.equal(remote.size,1);
});

test("a concurrent refresh reads one public address, routes per-member matches and rechecks revocation",async()=>{
  const a=await createTeam("采集甲",100),b=await createTeam("采集乙",100);
  const url="https://example.org/updates";
  const html='<main><article><a href="/a">光伏储能项目</a></article><article><a href="/b">芯片研究报告</a></article></main>';
  const page=async()=>({url,html});
  const add=async(member:string,intent:string)=> (await confirm(member,url,await inspectAddress({url,intent},page,false)))!.id;
  const x=await add(a.memberId,"只看光伏"),y=await add(b.memberId,"只看芯片");
  let fetches=0;
  const fetch=async()=>{fetches++;return page();};
  await Promise.all([collectWatch(x,fetch),collectWatch(y,fetch)]);
  assert.equal(fetches,1);
  const feed=async(team:typeof a)=>(await req(team.headers,"/api/team/stream")).json().items.map((r:{title:string})=>r.title);
  assert.deepEqual(await feed(a),["光伏储能项目"]);assert.deepEqual(await feed(b),["芯片研究报告"]);
  const quality=(await req(a.headers,"/api/team/source-report")).json().rows;
  assert.equal(quality.length,1);
  assert.deepEqual([quality[0].id,quality[0].fetched,quality[0].matched,quality[0].changed],[x,2,1,1]);
  const late=await add(a.memberId,"只看储能");
  assert.equal(await collectWatch(late,fetch),undefined);
  assert.equal(fetches,1);
  const [aligned]=await sql`SELECT count(distinct next_run)=1 AS same FROM member_watches WHERE id IN (${x},${y},${late})`;
  assert.ok(aligned?.same);
  const due=()=>sql`UPDATE member_watches SET next_run=now() WHERE id IN (${x},${y})`;
  await due();await collectWatch(y,fetch);assert.equal(fetches,2);
  const evidence=()=>sql`SELECT revision FROM watch_evidence WHERE watch_id IN (${x},${y})`;
  assert.equal((await evidence()).length,2);
  await due();
  await collectWatch(x,async()=>{
    await sql`UPDATE team_members SET revoked_at=now() WHERE id=${b.memberId}`;
    return {url,html:html.replace("项目","项目更新").replace("报告","报告更新")};
  });
  assert.deepEqual(await feed(a),["光伏储能项目更新"]);
  assert.equal((await evidence()).length,3);
  assert.equal((await sql`SELECT revision FROM watch_evidence WHERE watch_id=${y}`).length,1);
});

test("trial compares alternatives, clarifies empty matches and handles structured feeds without a model",async()=>{
  const url="https://example.org/news";
  const read=async(u:string)=>({url:u,html:u===url?
    '<link rel="alternate" type="application/rss+xml" href="/feed"><article><a href="/alpha">光伏电池订单</a></article>':
    '<rss><channel><item><title>软件动态</title><link>https://example.org/beta</link></item></channel></rss>'});
  const chosen=await inspectAddress({url,intent:"只看电池"},read,false);
  assert.equal(chosen.plan.mode,"list");assert.equal(chosen.matched,1);
  assert.ok(chosen.attempts.some(a=>a.count===1&&a.matched===0));
  const empty=await inspectAddress({url,intent:"只看芯片"},read,false);
  assert.equal(empty.matched,0);assert.ok(empty.clarification);
  await assert.rejects(confirm(randomUUID(),url,empty),/试采/);
  const json=await inspectAddress({url,intent:""},async()=>({url,html:JSON.stringify({items:[
    {title:"新材料项目",url:"https://example.org/a"},{title:"不可使用",url:"javascript:alert()"}]})}),false);
  assert.equal(json.plan.mode,"json");assert.equal(json.matched,1);
  const github=await inspectAddress({url:"https://github.com/example/demo",intent:""},async target=>{
    assert.ok(target.endsWith("/releases.atom"));
    return {url:target,html:'<feed><entry><title>公开版</title><link href="/example/demo/releases/1"/></entry></feed>'};
  },false);
  assert.equal(github.plan.target,"https://github.com/example/demo/releases.atom");
  const sitemap=await inspectAddress({url,intent:""},async()=>({url,html:'<urlset><url><loc>https://example.org/x</loc></url></urlset>'}),false);
  assert.equal(sitemap.samples[0]?.url,"https://example.org/x");
});

test("AI can choose a verified reading mode, never supply the actual sample or target",async()=>{
  const local=await stub(async()=>({choices:[{message:{content:JSON.stringify({mode:"list",include:["电池"],exclude:["招聘"],target:"https://invalid.example/"})}}],usage:{total_tokens:80}}));
  const keys=["LLM_BASE_URL","LLM_API_KEY","LLM_MODEL","MONITOR_RELAY_MODEL"];
  const saved=keys.map(k=>process.env[k]);
  try{
    process.env.LLM_BASE_URL=local.url;process.env.LLM_API_KEY="fixture";process.env.LLM_MODEL="team-model";
    delete process.env.MONITOR_RELAY_MODEL;
    const url="https://example.org/ai-preview";
    const result=await inspectAddress({url,intent:"帮我寻找新能源进展，不需要人事信息"},async()=>({url,
      html:'<article><a href="/a">电池工厂投产</a></article><article><a href="/b">电池招聘信息</a></article>'}),true);
    assert.equal(result.plan.assisted,true);
    assert.equal(result.plan.target,url);assert.equal(result.matched,1);assert.equal(result.samples[0]?.title,"电池工厂投产");
  }finally{
    keys.forEach((k,i)=>{if(saved[i]===undefined)delete process.env[k];else process.env[k]=saved[i];});
    await local.close();
  }
});

import {consumeReview} from "@aihot/backend/teams/search-review";
import type {Investigation} from "@aihot/backend/teams/monitors";

test("candidate discovery uses existing tags and reviewed model output without fetching or following leads",async t=>{
  const a=await createTeam("推荐甲",4000),b=await createTeam("推荐乙",4000);
  const settings={COLLECT_ENABLED:"false",LLM_API_KEY:"fixture",LLM_MODEL:"team-model",TEAM_MODEL_TOKEN_CEILINGS:'{"llm/team-model":2500}'};
  const local=await stub(async()=>({choices:[{message:{content:JSON.stringify({
    keywords:["低空航空"],leads:[{name:"测试协会",reason:"核实技术更新",query:"测试协会 官网",url:"https://never-fetch.invalid/"}]})}}],
    usage:{total_tokens:25}}));
  t.after(()=>local.close());
  for(const [key,value] of Object.entries({...settings,LLM_BASE_URL:local.url})){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  await sql`INSERT INTO sources(id,name,kind,config,tags) VALUES ('air-pool','行业观察','rss','{}',ARRAY['低空航空'])`;
  await req(a.headers,"/api/team/watches","POST",{kind:"topic",value:"低空航空"});
  const suggestions=async(owner:typeof a)=>(await req(owner.headers,"/api/team/pool")).json().suggested;
  assert.equal((await suggestions(a))[0].id,"air-pool");
  assert.deepEqual(await suggestions(b),[]);
  assert.equal(local.hits(),0);
  const task=await req(a.headers,"/api/team/investigations","POST",{kind:"suggest",query:"飞行器创新"});
  assert.equal(task.statusCode,202,task.body);
  const boss=await getBoss();
  const [job]=await boss.fetch<Investigation>(QUEUES.investigate);
  assert.ok(job&&job.data.kind==="suggest");
  const r=await investigate(job.data);
  await boss.complete(QUEUES.investigate,job.id,r);
  assert.ok("leads" in r&&r.assisted);
  assert.equal(r.candidates[0]?.id,"air-pool");
  assert.equal(r.leads[0]?.name,"测试协会");
  assert.ok(!JSON.stringify(r).includes("never-fetch"));
  assert.equal((await req(a.headers,"/api/team/investigations/"+job.id+"/confirm","POST")).statusCode,404);
  assert.equal((await req(a.headers,"/api/team/watches")).json().length,1);
  assert.equal((await sql`SELECT id FROM yuanbao_reviews WHERE member_id=${a.memberId}`).length,0);
  assert.equal((await teamBalance(a.id)).spent,25);
  const list=async()=> (await req(a.headers,"/api/team/discovery")).json();
  const {candidates,topics}=await list();
  assert.equal(candidates.length,2);
  assert.deepEqual((await req(b.headers,"/api/team/discovery")).json().candidates,[]);
  const lead=candidates.find((i:{source_id:string|null})=>!i.source_id);
  const source=candidates.find((i:{source_id:string|null})=>i.source_id);
  const review="/api/team/candidates/"+lead.id+"/review";
  const url="https://example.org/news",approval={decision:"approved",confirmed:true,url};
  const reader=await provision(a.id,"只读","reader");
  assert.equal((await req({authorization:"Bearer "+reader.token},review,"POST",approval)).statusCode,403);
  assert.equal((await req(b.headers,review,"POST",approval)).statusCode,409);
  assert.equal((await req(a.headers,review,"POST",{decision:"approved",url})).statusCode,400);
  process.env.COLLECT_ENABLED="true";
  const preview={kind:"preview",url,candidateId:lead.id};
  assert.equal((await req(a.headers,"/api/team/investigations","POST",preview)).statusCode,409);
  await assert.rejects(investigate({...preview,kind:"preview",team:a.id,member:a.memberId,intent:""}));
  assert.equal((await req(a.headers,review,"POST",approval)).statusCode,200);
  assert.equal((await req(a.headers,"/api/team/investigations","POST",{...preview,url:url+"/changed"})).statusCode,409);
  assert.equal((await req(a.headers,"/api/team/watches")).json().length,1);
  const add=()=>req(a.headers,"/api/team/watches","POST",{kind:"source",value:"air-pool"});
  assert.equal((await add()).statusCode,409);
  const poolReview="/api/team/candidates/"+source.id+"/review";
  assert.equal((await req(a.headers,poolReview,"POST",{decision:"rejected"})).statusCode,200);
  assert.equal((await add()).statusCode,409);
  const path="/api/team/watches/"+topics[0].id+"/discovery";
  assert.equal((await req(b.headers,path,"POST",{enabled:true})).statusCode,404);
  assert.equal((await req(a.headers,path,"POST",{enabled:true})).statusCode,200);
  await scheduleDiscovery();await scheduleDiscovery();
  const [daily]=await boss.fetch<Investigation>(QUEUES.investigate);
  assert.ok(daily&&daily.data.kind==="suggest"&&daily.data.topicId===topics[0].id);
  await boss.complete(QUEUES.investigate,daily.id,await investigate(daily.data));
  assert.equal((await list()).candidates.length,2);
  assert.equal((await add()).statusCode,409);
  assert.equal((await req(a.headers,poolReview,"POST",{decision:"approved",confirmed:true,sourceId:"air-pool"})).statusCode,200);
  assert.equal((await add()).statusCode,200);
  await req(a.headers,path,"POST",{enabled:false});
});

test("personal monitors remove interface noise and surface empty, failed and overdue runs",async()=>{
  const a=await createTeam("质量",100);
  const url="https://example.org/quality";
  const page=async()=>({url,html:"<main><nav>导航</nav><article><h1>技术快讯</h1><p>量子材料项目取得技术进展，计划启动中试验证。</p><aside>广告</aside><div class='share-buttons'>分享</div></article></main>"});
  const trial=await inspectAddress({url,intent:""},page,false);
  assert.match(trial.samples[0]!.excerpt,/中试验证/);
  assert.doesNotMatch(trial.samples[0]!.excerpt,/导航|广告|分享/);
  const {id}=(await confirm(a.memberId,url,trial))!;
  const stats=async()=> (await req(a.headers,"/api/team/source-report")).json().rows[0];
  const due=()=>sql`UPDATE member_watches SET next_run=now()-interval '1 hour' WHERE id=${id}`;
  await due();assert.match((await stats()).alert,/逾期/);
  await collectWatch(id,async()=>({url,html:""}));
  assert.match((await stats()).alert,/无可读/);
  await due();await collectWatch(id,async()=>{throw new Error("network");});
  assert.match((await stats()).alert,/失败/);
  await due();await collectWatch(id,page);
  const row=await stats();
  assert.deepEqual([row.alert,row.attempts,row.failed,row.changed],[null,3,2,1]);
});

test("Yuanbao requires a fresh single-use human review of the exact outbound query",async t=>{
  const a=await createTeam("核验甲",500),b=await createTeam("核验乙",500);
  for(const [key,value] of Object.entries({YUANBAO_SEARCH_KEY:"fixture",COLLECT_ENABLED:"true"})){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const path="/api/team/investigations",query="公开技术报道";
  const prepare=async()=> (await req(a.headers,"/api/team/search-reviews","POST",{query})).json();
  const reader=await provision(a.id,"搜索只读","reader");
  const headers={authorization:"Bearer "+reader.token};
  assert.equal((await req(headers,"/api/team/search-reviews","POST",{query})).statusCode,403);
  const legacy={kind:"lookup",provider:"yuanbao",query};
  assert.equal((await req(a.headers,path,"POST",legacy)).statusCode,400);
  const review=await prepare();
  assert.ok(review.id&&review.query===query);
  const boss=await getBoss();
  assert.equal((await boss.fetch(QUEUES.investigate)).length,0);
  const submit={...legacy,reviewId:review.id,confirmed:true};
  assert.equal((await req(b.headers,path,"POST",submit)).statusCode,409);
  assert.equal((await req(a.headers,path,"POST",{...submit,query:"不同搜索词"})).statusCode,409);
  assert.equal((await req(a.headers,path,"POST",{...submit,confirmed:false})).statusCode,400);
  const expired=await prepare();
  await sql`UPDATE yuanbao_reviews SET expires_at=now()-interval '1 hour' WHERE id=${expired.id}`;
  assert.equal((await req(a.headers,path,"POST",{...submit,reviewId:expired.id})).statusCode,409);
  const results=await Promise.all([req(a.headers,path,"POST",submit),req(a.headers,path,"POST",submit)]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[202,409]);
  const [task]=await boss.fetch<Investigation>(QUEUES.investigate);
  assert.ok(task&&task.data.kind==="lookup"&&task.data.provider==="yuanbao");
  await assert.rejects(consumeReview({...task.data,query:"篡改"}));
  await consumeReview(task.data);
  await assert.rejects(consumeReview(task.data));
  await boss.complete(QUEUES.investigate,task.id,{results:[]});
  const fresh=await prepare();
  assert.equal((await req(a.headers,path,"POST",{...submit,reviewId:fresh.id})).statusCode,202);
  const [next]=await boss.fetch<Investigation>(QUEUES.investigate);
  assert.ok(next&&next.data.kind==="lookup"&&next.data.provider==="yuanbao");
  await sql`UPDATE team_members SET revoked_at=now() WHERE id=${a.memberId}`;
  await assert.rejects(consumeReview(next.data));
  await boss.complete(QUEUES.investigate,next.id,{results:[]});
  assert.equal((await teamBalance(a.id)).spent,0);
});

import {extractIndustry} from "@aihot/backend/teams/industry-extract";
import {structureIndustry} from "@aihot/backend/teams/industry";

test("industry extraction distinguishes organizations, products, project plans, money and counterevidence",()=>{
  const title="CATL 拟投资50亿元在合肥建设年产20GWh的固态电池生产基地，预计2028年投产。";
  const result=extractIndustry(title,"宁德时代否认已经量产。");
  const firm=result.entities.find(i=>i.name==="宁德时代");
  assert.deepEqual(firm?.aliases,["CATL","宁德时代"]);
  assert.ok(result.entities.some(e=>e.kind==="技术"&&e.name==="固态电池"));
  const capital=result.events.find(e=>e.category==="投资扩产")!;
  assert.equal(capital.actor_key,firm?.key);
  assert.equal(capital.status,"计划或预期");
  assert.equal(capital.amount,5000000000);
  assert.equal(capital.currency,"CNY");
  assert.equal(capital.capacity,20);
  assert.equal(capital.capacity_unit,"GWh/年");
  assert.equal(capital.details.place,"合肥");
  assert.equal(capital.time_expression,null);
  assert.ok(result.events.some(e=>e.time_expression==="2028年"&&e.status==="计划或预期"&&e.stage==="投产量产"));
  assert.ok(result.events.some(e=>e.status==="否认或未实现"&&e.evidence_field==="summary"));
  assert.equal(result.events.filter(e=>e.amount!==null).length,1);
  const english=extractIndustry("CATL plans to invest $2 billion in a battery factory.","");
  assert.equal(english.events[0]?.amount,2000000000);
  assert.equal(english.events[0]?.currency,"USD");
  const deal=extractIndustry("测试公司以21亿美元估值融资2亿美元","初创公司 ExampleCorp 获得2亿美元C轮融资，估值达21亿美元。");
  assert.equal(deal.events[0]?.amount,200000000);assert.equal(deal.events[0]?.details.round,"C轮");
  assert.equal(extractIndustry("比亚迪宣布完成融资，估值为20亿元。","").events[0]?.amount,null);
  assert.equal(extractIndustry("比亚迪拟投资30至50亿元新建产线。","").events[0]?.amount,null);
  assert.equal(extractIndustry("华为中标2.5亿元的设备采购项目","").events[0]?.amount,250000000);
  assert.equal(extractIndustry("华为计划招聘200名工程师","").events[0]?.category,"人才招聘");
  assert.equal(extractIndustry("微软、谷歌出现在同一份市场综述","").events.length,0);
  assert.ok(!extractIndustry("ChatGPT 推出新版本","").entities.some(e=>e.name==="OpenAI"));
  const partners=extractIndustry("Google 暂停与 Mercor 的合作","").events[0]!;
  const denied=extractIndustry("宁德时代与比亚迪未签署合作协议","").events[0]!;
  assert.equal(denied.status,"否认或未实现");assert.deepEqual(denied.details.partners,[]);
  assert.equal(partners.status,"中止或延期");assert.equal(partners.details.partners.length,1);
  const releases=extractIndustry("OpenAI 发布 ChatGPT 桌面版，另一项更新推迟。","");
  assert.equal(releases.events[0]?.status,"来源陈述");
  for(const e of result.entities)for(const m of e.mentions)
    assert.equal((m.field==="title"?title:"宁德时代否认已经量产。").slice(m.start,m.end),m.text);
});

test("materialized personal events are scoped, idempotent, revision-safe and disappear on unsubscribe",async t=>{
  const a=await createTeam("台账甲",0),b=await createTeam("台账乙",0);
  const old=process.env.COLLECT_ENABLED;
  t.after(()=>{if(old===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=old;});
  process.env.COLLECT_ENABLED="true";
  const url="https://example.org/industry";
  const page=(title:string)=>async()=>({url,html:"<rss><channel><item><title>"+title+"</title><link>https://example.org/project</link></item></channel></rss>"});
  const first=page("CATL 计划投资20亿元在合肥建设新工厂");
  const draft=await inspectAddress({url,intent:""},first,false);
  const id=(await confirm(a.memberId,url,draft))!.id;
  await collectWatch(id,first);
  const ledger=async(owner:typeof a,query="")=>{
    const r=await req(owner.headers,"/api/team/industry?scope=personal&q=CATL"+query);
    assert.equal(r.statusCode,200,r.body);return r.json();
  };
  await structureIndustry();
  const personal=async(owner:typeof a)=>(await req(owner.headers,"/api/team/industry/atlas?scope=personal&q=CATL")).json();
  const mineAtlas=await personal(a);
  assert.equal(mineAtlas.page.name,"宁德时代");
  assert.equal(mineAtlas.page.history.length,0);
  assert.equal(mineAtlas.page.docs[0].events[0].status,"计划或预期");
  assert.equal((await personal(b)).page,null);
  assert.equal((await req(b.headers,"/api/team/industry/atlas?scope=personal&key="+encodeURIComponent(mineAtlas.page.key))).json().page,null);
  const mine=await ledger(a,"&category="+encodeURIComponent("投资扩产"));
  assert.equal(mine.summary.events,1);assert.equal(mine.events[0].actor,"宁德时代");
  assert.ok(Number.isFinite(Date.parse(mine.events[0].processed_at)));
  assert.equal(mine.events[0].amount,2000000000);
  assert.equal((await ledger(b)).summary.entities,0);
  assert.equal((await structureIndustry())?.documents,0);
  await sql`UPDATE member_watches SET next_run=now() WHERE id=${id}`;
  await collectWatch(id,page("CATL 取消投资20亿元的建厂项目"));
  assert.equal((await ledger(a)).summary.events,0);
  await structureIndustry();
  const updated=await ledger(a);
  assert.equal(updated.events[0].status,"中止或延期");assert.equal(updated.events[0].revision,2);
  assert.equal(updated.summary.events,1);
  await req(a.headers,"/api/team/watches/"+id,"DELETE");
  assert.equal((await ledger(a)).summary.entities,0);
  assert.equal((await sql`SELECT 1 FROM industry_documents WHERE watch_id=${id}`).length,0);
});

test("industry ledger honors embargo, edits without revision increments, and immediate withdrawal",async t=>{
  const a=await createTeam("台账丙",0),id="industry-news";
  const prior=process.env.COLLECT_ENABLED;
  t.after(()=>{if(prior===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=prior;});
  process.env.COLLECT_ENABLED="true";
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'企业公告','rss','{}')`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,published_at)
    VALUES(${id},${id},${id},'https://example.org/policy','公告',now(),now(),now())`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
    VALUES(${id},'工信部发布政策征求意见稿',${id},'news','https://example.org/policy',now(),now(),now(),now(),true,true,now()+interval '1 hour')`;
  const read=async()=> (await req(a.headers,"/api/team/industry?scope=public&q="+encodeURIComponent("工信部"))).json();
  await structureIndustry();assert.equal((await read()).summary.events,0);
  await sql`UPDATE publications SET visible_after=now()-interval '1 second' WHERE article_id=${id}`;
  await structureIndustry();
  assert.equal((await read()).events[0].category,"政策监管");
  const {compileAtlas}=await import("@aihot/backend/teams/atlas");
  const wiki=async()=> (await req(a.headers,"/api/team/industry/atlas?q="+encodeURIComponent("工信部"))).json().page;
  await compileAtlas();
  assert.equal((await compileAtlas())?.changed,0);
  const first=await wiki();
  assert.equal(first.synced,true);
  assert.ok(first.related.some((e:{name:string})=>e.name==="政策监管"));
  await sql`UPDATE publications SET title='工信部发布新规征求意见' WHERE article_id=${id}`;
  assert.equal((await read()).summary.events,0);
  assert.equal(await wiki(),null);
  await structureIndustry();assert.equal((await read()).summary.events,1);
  assert.notEqual((await wiki()).version,first.version);
  await compileAtlas();
  assert.equal((await wiki()).docs[0].change,"修订");
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  assert.equal((await read()).summary.entities,0);
  assert.equal(await wiki(),null);
  assert.equal((await structureIndustry())?.removed,1);
});

test("project ticker and event evidence respect visibility, actor and claim status",async t=>{
  const a=await createTeam("项目聚合",0),key=randomUUID(),before=process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED="true";
  t.after(()=>{if(before===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=before;});
  const [story]=await sql`INSERT INTO stories(public_id,title,first_report_at,latest_at) VALUES(${key},${key},now(),now()) RETURNING id`;
  const [fact]=await sql`INSERT INTO facts(public_id,story_id,title) VALUES(${key},${story!.id},${key}) RETURNING id`;
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${key},'项目源','rss','{}')`;
  for(let n=0;n<11;n++){
    const id=key+n,url='https://github.com/example/'+(n===10?'second':'first')+'/releases/tag/'+(n?'trunk%2F'+n:'v1.2.3');
    const title=(n===10?'宁德时代拟投资20亿元新建产线':'宁德时代投资20亿元新建产线')+' · '+n;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,published_at)
      VALUES(${id},${key},${id},${url},${title},now(),now(),now())`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after,fact_id)
      VALUES(${id},${title},${key},'news',${url},now(),now(),now(),now(),true,true,now()-interval '1 second',${fact!.id})`;
  }
  const pulse=async()=> (await req({},"/api/site/pulse")).json().latest;
  const rows=await pulse(),first=rows.find((r:{repo:string})=>r.repo==="example/first");
  assert.equal(first.volume,10);assert.equal(first.updates.length,10);
  assert.equal(first.updates.filter((r:{kind:string})=>r.kind==="数字版本标签").length,1);
  assert.ok(rows.some((r:{repo:string})=>r.repo==="example/second"));
  await structureIndustry();
  const read=async()=> (await req(a.headers,"/api/team/industry?scope=public&q="+encodeURIComponent("宁德时代"))).json();
  const ledger=await read();
  assert.equal(ledger.summary.events,2);assert.equal(ledger.summary.mentions,11);
  assert.deepEqual(ledger.events.map((r:{citations:unknown[]})=>r.citations.length).sort((a:number,b:number)=>a-b),[1,10]);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${key+'0'}`;
  assert.equal((await read()).summary.mentions,10);
  assert.equal((await pulse()).find((r:{repo:string})=>r.repo==="example/first").volume,9);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE source_id=${key}`;
  await structureIndustry();
});

test("personal source packs gate recommendations, isolate members and deliver current evidence",async()=>{
  const a=await createTeam("专题甲",0),b=await createTeam("专题乙",0);
  const reader=await provision(a.id,"只读","reader");
  const path="/api/team/packs",source="pack-observer";
  await sql`INSERT INTO sources(id,name,kind,config) VALUES (${source},'实证观察','rss','{}')`;
  for(const [i,title] of ["OpenAI 发布 NovaX 可穿戴设备","OpenAI 发布 NovaY 可穿戴设备","OpenAI 发布 NovaZ"].entries()){
    const id=source+i,url="https://example.org/pack/"+i;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
      VALUES(${id},${source},${id},${url},${title},now(),now())`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
      VALUES(${id},${title},${source},'news',${url},now(),now(),now(),now(),true,true,now()-interval '1 minute')`;
  }
  const draft={name:"可穿戴专题",industry:null,terms:["可穿戴设备"],sources:[source],watches:[],articles:[]};
  const suggest=async()=>{
    const res=await req(a.headers,path+"/recommend","POST",{terms:draft.terms});
    assert.equal(res.statusCode,200,res.body);
    return res.json().find((r:{id:string})=>r.id===source);
  };
  assert.equal((await suggest()).relation,null);
  await structureIndustry();
  const r=await suggest();
  assert.equal(r.match,67);assert.equal(r.relation,100);assert.ok(r.entities.includes("OpenAI"));
  assert.equal(r.decision,"pending");
  assert.equal((await req(a.headers,path,"POST",draft)).statusCode,409);
  assert.equal((await req({authorization:"Bearer "+reader.token},path,"POST",draft)).statusCode,403);
  assert.equal((await req(a.headers,"/api/team/candidates/"+r.review+"/review","POST",{decision:"approved",confirmed:true,sourceId:source})).statusCode,200);
  assert.deepEqual((await req(a.headers,path)).json().items,[]);
  const create=await req(a.headers,path,"POST",draft);
  assert.equal(create.statusCode,200,create.body);
  const {id,version}=create.json();
  const preview=await req(a.headers,path+"/preview","POST",draft);
  assert.equal(preview.json().hits,2,preview.body);assert.equal(preview.json().total,3);
  assert.equal(preview.json().excluded[0].title,"OpenAI 发布 NovaZ");
  const global=[{field:"title",mode:"all",words:["OpenAI","Nova"]},{field:"title",mode:"exclude",words:["NovaY"]}];
  const rule={id:source,tags:["重点"],rules:[{field:"title",mode:"any",words:["NovaY"]}]};
  for(const [mode,hits] of [["inherit",1],["stack",0],["independent",1],["off",3]] as const){
    const r=await req(a.headers,path+"/preview","POST",{...draft,settings:{global,overrides:[{...rule,mode}]}});
    assert.equal(r.json().hits,hits,r.body);
    if(mode==="independent")assert.match(r.json().examples[0].title,/NovaY/);
  }
  assert.equal((await req(a.headers,path+"/preview","POST",{...draft,settings:{global:[{...global[0],field:"date"}]}})).statusCode,400);
  const shortlist="/api/team/shortlist";
  assert.equal((await req(a.headers,shortlist,"POST",{id:source,save:true})).json()[0].source_id,source);
  assert.deepEqual((await req(b.headers,shortlist)).json(),[]);
  const requests="/api/team/source-requests";
  const urls=["https://example.org/test","https://example.org/test","bad"];
  const batch=await req(a.headers,requests,"POST",{urls});
  assert.deepEqual(batch.json().map((r:{state:string})=>r.state),["pending","duplicate","invalid"]);
  await req(a.headers,requests,"POST",{urls});
  assert.equal((await req(a.headers,requests)).json().length,1);
  assert.deepEqual((await req(b.headers,requests)).json(),[]);
  const review="/api/admin/source-requests/"+batch.json()[0].id;
  assert.equal((await req(a.headers,review,"PATCH",{state:"approved"})).statusCode,401);
  assert.equal((await req(admin,review,"PATCH",{state:"approved"})).statusCode,400);
  const {trialDemand}=await import("@aihot/backend/teams/demand");
  const env=process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED="true";
  try{
    const proof=await trialDemand(async()=>({sourceId:source,name:"测试",filter:{include:[],exclude:[],assisted:false},
      matched:1,count:1,samples:[],recommendation:"公开源",reason:"已匹配",clarification:undefined}));
    assert.equal(proof?.stage,"review");
    const [check]=await sql`SELECT revision FROM demand_trials WHERE request_id=${batch.json()[0].id}`;
    const approve={revision:check!.revision,action:"approve"};
    assert.equal((await req(a.headers,review,"PATCH",approve)).statusCode,401);
    assert.equal((await req(admin,review,"PATCH",approve)).statusCode,200);
    assert.equal((await req(admin,review,"PATCH",approve)).statusCode,409);
    const accepted=(await req(a.headers,requests)).json()[0];
    assert.equal(accepted.state,"approved");
    assert.ok(accepted.watch_id);
    assert.equal((await req(a.headers,"/api/team/watches/"+accepted.watch_id,"DELETE")).statusCode,200);
  }finally{if(env===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=env;}
  const local="/api/team/collections/local";
  const spec={operation:"Q04",from:"2020-01-01",where:{field:"org",op:"eq",value:"example"}};
  const lookup=await req(a.headers,local,"POST",{spec});
  assert.equal(lookup.json().examined,0,lookup.body);
  assert.equal((await req(a.headers,requests)).json().length,1);
  assert.equal((await req(a.headers,local,"POST",{spec,submit:true})).json().request.state,"pending");
  assert.equal((await req(a.headers,local,"POST",{spec:{...spec,where:{field:"au",op:"contains",value:"x"}}})).statusCode,409);
  assert.equal((await req(a.headers,requests)).json().length,2);
  assert.equal((await req(b.headers,requests)).json().length,0);
  const brief="/api/team/brief?pack="+id;
  const daily=await req(a.headers,brief);
  assert.equal(daily.json().items.length,2,daily.body);
  assert.equal((await req(b.headers,brief)).statusCode,404);
  const createDelivery="/api/team/deliveries/"+id;
  const setup={version:1,cadence:"week",hour:9,minute:30};
  assert.equal(nextDelivery(new Date("2026-01-31T06:00:00Z"),"month",9,0).toISOString(),"2026-02-01T01:00:00.000Z");
  assert.equal((await req(a.headers,createDelivery+"/preview","POST",{...setup,days:0})).json().hits,0);
  assert.equal((await req(a.headers,createDelivery+"/preview","POST",setup)).json().hits,2);
  const first=await req(a.headers,createDelivery,"POST",setup);
  assert.equal(first.json().hits,2,first.body);
  assert.equal((await req(a.headers,createDelivery,"POST",setup)).statusCode,409);
  assert.equal((await req(a.headers,"/api/team/deliveries")).json().editions[0].unread,false);
  const issuePath="/api/team/editions/"+first.json().id;
  assert.equal((await req(a.headers,issuePath)).json().length,2);
  assert.deepEqual((await req(b.headers,issuePath)).json(),[]);
  const notePath=path+"/"+id+"/notes";
  const note={day:daily.json().day,version:0,packVersion:version,body:"待复核",citations:[daily.json().items[0].refs[0].key]};
  assert.equal((await req(b.headers,notePath,"POST",note)).statusCode,404);
  assert.equal((await req(a.headers,notePath,"POST",note)).json().version,1);
  assert.equal((await req(a.headers,notePath,"POST",note)).statusCode,409);
  assert.equal((await req(a.headers,notePath,"POST",{...note,version:1,body:"对照"})).json().version,2);
  const quality=await req(a.headers,"/api/team/source-report");
  assert.deepEqual(quality.json().rows[0].packs,[draft.name]);
  assert.equal(Number(quality.json().rows[0].week),2);
  const query="/api/team/industry/atlas?scope=personal&q=OpenAI&pack="+id;
  assert.equal((await req(a.headers,query)).json().page.count,2);
  assert.equal((await req(b.headers,query)).json().page,null);
  const hits=async(t:typeof a)=>(await req(t.headers,"/api/team/stream?watch="+id)).json().items;
  assert.equal((await hits(a)).length,2);
  assert.equal((await req(a.headers,"/api/team/pulse?watch="+id)).json().week,2);
  assert.deepEqual(await hits(b),[]);
  assert.equal((await req(b.headers,path+"/"+id,"PATCH",{pack:draft,version})).statusCode,409);
  assert.deepEqual((await req(b.headers,path)).json().items,[]);
  const broad=await req(a.headers,path,"POST",{...draft,industry:"测试领域",full_feed:true});
  assert.equal(broad.statusCode,200,broad.body);
  const both=(await req(a.headers,"/api/team/source-report")).json().rows;
  assert.equal(both.length,1);assert.equal(both[0].packs.length,2);
  assert.ok((await req(a.headers,"/api/team/discovery")).json().packTerms.includes(draft.terms[0]));
  assert.equal((await req(b.headers,"/api/team/discovery/from-pack","POST",{term:draft.terms[0]})).statusCode,404);
  const compare="/api/team/industry/atlas?scope=personal&pack="+id+"&question=";
  assert.equal((await req(a.headers,compare+encodeURIComponent("OpenAI 与 MissingFirm 比较"))).json().page,null);
  assert.equal((await req(a.headers,compare+encodeURIComponent("OpenAI 出口许可"))).json().page,null);
  assert.equal((await req(a.headers,"/api/team/stream?watch="+broad.json().id)).json().items.length,3);
  const historyTarget=path+"/"+broad.json().id;
  assert.equal((await req(a.headers,historyTarget,"PATCH",{version:1,pack:{...draft,full_feed:true,name:"改名"}})).statusCode,200);
  const restore={version:2,from:1,confirmed:true};
  assert.equal((await req(b.headers,historyTarget+"/restore","POST",restore)).statusCode,404);
  assert.equal((await req(a.headers,historyTarget+"/restore","POST",{...restore,confirmed:false})).statusCode,400);
  assert.equal((await req(a.headers,historyTarget+"/restore","POST",restore)).json().version,3);
  assert.equal((await req(a.headers,historyTarget+"/restore","POST",restore)).statusCode,409);
  const prior=(await req(a.headers,"/api/team/pack-history?id="+broad.json().id)).json();
  assert.equal(prior[0].snapshot.name,"改名");
  assert.equal(prior[0].restored_from,1);
  assert.equal(prior.length,2);
  const keyword=await req(a.headers,path,"POST",{...draft,sources:[]});
  assert.equal((await req(a.headers,"/api/team/stream?watch="+keyword.json().id)).json().items.length,2);
  const [privateWatch]=await sql`INSERT INTO member_watches(member_id,kind,watch_key,name,plan)
    VALUES(${a.memberId},'address','example','个人网址','{}') RETURNING id`;
  const personal={...draft,terms:[],sources:[],watches:[privateWatch!.id]};
  assert.equal((await req(b.headers,path,"POST",personal)).statusCode,409);
  assert.equal((await req(a.headers,path,"POST",personal)).statusCode,200);
  const cycle=(await sql`SELECT cutoff,due FROM pack_monitors WHERE pack_id=${id}`)[0]!;
  const late=source+"-late";
  for(const [i,backfill] of [true,false].entries()){
    const key=late+i,url="https://example.org/"+key;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
      VALUES(${key},${source},${key},${url},'可穿戴设备',now(),now())`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after,backfill)
      VALUES(${key},'可穿戴设备',${source},'news',${url},${new Date(+cycle.cutoff+1)},now()-interval '14 days',now()-interval '14 days',
      now(),true,true,now()-interval '1 minute',${backfill})`;
  }
  await dueDeliveries(cycle.due);
  await dueDeliveries(cycle.due);
  const issues=(await req(a.headers,"/api/team/deliveries")).json().editions;
  assert.equal(issues.length,2);
  assert.equal(issues[0].hits,1);
  assert.equal(issues[0].unread,true);
  assert.equal((await req(a.headers,"/api/team/editions/"+issues[0].id)).json()[0].url,"https://example.org/"+late+"1");
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=ANY(${[late+"0",late+"1"]})`;
  const pin={...draft,terms:[],sources:[],articles:[source+"2"]};
  assert.equal((await req(a.headers,path+"/"+id,"PATCH",{pack:pin,version})).statusCode,200);
  assert.equal((await req(a.headers,path+"/"+id,"PATCH",{pack:draft,version})).statusCode,409);
  assert.equal((await hits(a)).length,1);
  assert.equal((await req(a.headers,path)).json().news[0].title,"OpenAI 发布 NovaZ");
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${source+"2"}`;
  assert.deepEqual(await hits(a),[]);
  const removed=(await req(a.headers,brief)).json();
  assert.equal(removed.items.length,0);assert.equal(removed.notes.length,2);
  assert.ok(!JSON.stringify(removed.notes).includes("example.org"));
  assert.equal((await req(a.headers,notePath,"POST",{...note,version:2,packVersion:2})).statusCode,409);
  assert.equal((await req(a.headers,query)).json().page,null);
  assert.deepEqual((await req(a.headers,path)).json().news,[]);
  assert.equal((await suggest()).total,2);
  const endpoint=path+"/"+id;
  assert.equal((await req(b.headers,endpoint+"/impact")).statusCode,404);
  assert.equal((await req(a.headers,endpoint+"/impact")).json().notes,2);
  assert.equal((await req(a.headers,endpoint,"DELETE",{version:2,notes:1})).statusCode,409);
  assert.equal((await req(a.headers,endpoint,"DELETE",{version:2,notes:2,monitoring:true})).statusCode,200);
  assert.equal((await req(a.headers,"/api/team/deliveries")).json().tasks.length,0);
  assert.equal((await req(a.headers,issuePath)).json().length,2);
  const history="/api/team/pack-history?id="+id;
  assert.deepEqual((await req(b.headers,history)).json(),[]);
  const versions=(await req(a.headers,history)).json();
  assert.equal(versions.length,2);
  assert.deepEqual(versions[0].notes.map((n:{body:string})=>n.body),["对照","待复核"]);
  assert.equal(versions[1].snapshot.name,draft.name);
  assert.equal((await req(a.headers,brief)).statusCode,404);
});

test("questions derive a private plan and require a separate human decision before any monitoring",async t=>{
  const a=await createTeam("问题甲",6000),b=await createTeam("问题乙",0);
  const reader=await provision(a.id,"读者","reader");
  const source="question-gpu",jobs="/api/team/investigations",packs="/api/team/packs";
  const model=await stub(async()=>({choices:[{message:{content:JSON.stringify({
    name:"芯片观察",industry:"集成电路",entities:["NVIDIA","英伟达"],keywords:["GPU","出口限制"],
    signals:["出口许可变化"],leads:[{name:"半导体协会",reason:"政策原文",query:"协会公告",url:"https://ignored.invalid/"}]
  })}}],usage:{total_tokens:30}}));
  t.after(()=>model.close());
  for(const [key,value] of Object.entries({COLLECT_ENABLED:"false",LLM_API_KEY:"fixture",LLM_MODEL:"team-model",
    TEAM_MODEL_TOKEN_CEILINGS:'{"llm/team-model":2500}',LLM_BASE_URL:model.url})){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  await sql`INSERT INTO sources(id,name,kind,config,tags) VALUES (${source},'芯片观察站','rss','{}',ARRAY['GPU'])`;
  const prior=await req(a.headers,"/api/team/watches","POST",{kind:"source",value:source});
  assert.equal(prior.statusCode,200);
  const task={kind:"question",query:"我想持续跟踪英伟达 GPU 出口限制，有哪些新变化？"};
  assert.equal((await req({authorization:"Bearer "+reader.token},jobs,"POST",task)).statusCode,403);
  assert.equal((await req(a.headers,jobs,"POST",{...task,confirmed:true})).statusCode,400);
  const submit=async(localOnly:boolean)=>{
    const created=await req(a.headers,jobs,"POST",{...task,localOnly});
    assert.equal(created.statusCode,202,created.body);
    const boss=await getBoss();
    const [job]=await boss.fetch<Investigation>(QUEUES.investigate);
    assert.ok(job&&job.id===created.json().id&&job.data.kind==="question");
    const result=await investigate(job.data);
    await boss.complete(QUEUES.investigate,job.id,result);
    assert.equal((await req(b.headers,jobs+"/"+job.id)).statusCode,404);
    assert.equal((await req(a.headers,jobs+"/"+job.id+"/confirm","POST")).statusCode,404);
    assert.ok("candidates" in result&&"kind" in result&&result.kind==="question");
    assert.ok(result.candidates.some(r=>r.id===source));
    return result;
  };
  const plan=await submit(false);
  assert.ok(plan.assisted);assert.deepEqual(plan.signals,["出口许可变化"]);
  assert.ok(plan.keywords.includes("英伟达")&&!JSON.stringify(plan).includes("ignored.invalid"));
  const local=await submit(true);
  assert.ok(!local.assisted&&local.keywords.includes("GPU")&&!local.keywords.includes("哪些"));
  assert.equal(model.hits(),1);
  const draft={name:plan.name,industry:plan.industry,terms:plan.keywords,sources:[source],watches:[],articles:[]};
  const list=async()=>(await req(a.headers,"/api/team/discovery")).json().candidates;
  const candidate=(await list()).find((r:{source_id:string})=>r.source_id===source);
  assert.ok(candidate.assisted&&candidate.decision==="pending");
  const review="/api/team/candidates/"+candidate.id+"/review";
  const approval={decision:"approved",confirmed:true,sourceId:source};
  assert.equal((await req(b.headers,review,"POST",approval)).statusCode,409);
  assert.equal((await req(a.headers,review,"POST",{...approval,confirmed:false})).statusCode,400);
  assert.equal((await req(a.headers,review,"POST",{...approval,sourceId:"air-pool"})).statusCode,409);
  assert.equal((await req(a.headers,packs,"POST",draft)).statusCode,409);
  assert.equal((await req(a.headers,packs,"POST",{...draft,sources:[],watches:[prior.json().id]})).statusCode,409);
  assert.equal((await req(a.headers,review,"POST",{decision:"rejected"})).statusCode,200);
  assert.equal((await req(a.headers,"/api/team/watches","POST",{kind:"source",value:source})).statusCode,409);
  assert.equal((await req(a.headers,packs,"POST",{...draft,full_feed:true})).statusCode,409);
  assert.equal((await req(a.headers,review,"POST",approval)).statusCode,200);
  assert.equal((await req(a.headers,"/api/team/watches")).json().length,1);
  assert.deepEqual((await req(a.headers,packs)).json().items,[]);
  assert.equal((await req(a.headers,packs,"POST",draft)).statusCode,200);
  assert.deepEqual((await req(b.headers,packs)).json().items,[]);
  assert.equal((await sql`SELECT id FROM yuanbao_reviews WHERE member_id=${a.memberId}`).length,0);
});

import {commercial,forecast,labSummary} from "@aihot/backend/teams/decisions";

test("commercial signals, numerical evidence and strictly historical windows",()=>{
  assert.equal(commercial("拟签订合同")?.status,"意向或预期");
  assert.equal(commercial("尚未完成交付")?.status,"否认或变更");
  assert.equal(commercial("Q2 营收 221 亿美元")?.stage,"收入披露");
  assert.equal(commercial("采购合同已完成验收")?.stage,"交付");
  assert.equal(commercial("收到货款 100 万元")?.stage,"回款");
  assert.equal(commercial("积极探索机会"),null);
  const d=86400000;
  assert.equal(forecast(1,[d],0,2*d).probability,null);
  const base=forecast(1,[d,2*d],0,9*d);
  const changed=forecast(1,[d,2*d,8*d,10*d],0,9*d);
  assert.equal(changed.tests.length,6);
  assert.equal(changed.tests[0]?.probability,base.tests[0]?.probability);
  assert.equal(changed.tests[0]?.actual,1);
  assert.deepEqual(changed.tests.slice(1),base.tests.slice(1));
  const run=labSummary();
  assert.ok(run.passed&&run.maximum.residual<1e-6);
  assert.match(run.commit,/^[0-9a-f]{40}$/);
});

test("deal review and forecast closure honor team, role, expiry, withdrawal and concurrent updates",async()=>{
  const a=await createTeam("决策甲",0),b=await createTeam("决策乙",0);
  const reader=await provision(a.id,"读者","reader");
  const path="/api/team/decisions",q=randomUUID();
  await sql`INSERT INTO sources(id,name,kind,config) VALUES (${q},'公开材料','rss','{}')`;
  for(const [i,days] of [9,4,2].entries()){
    const id=q+i,url="https://example.org/"+id,title=q+" 签署采购合同 "+i;
    const at=new Date(Date.now()-days*86400000);
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
      VALUES(${id},${q},${id},${url},${title},${at},${at})`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
      VALUES(${id},${title},${q},'news',${url},${at},${at},${at},${at},true,false,${at})`;
  }
  const read=async(h:Record<string,string>)=>{
    const res=await req(h,path+"?q="+q);
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  };
  const first=await read(a.headers);
  assert.equal(first.total,3);
  const review={fingerprint:first.items[0].fingerprint,buyer:"甲方",seller:"乙方",reference:"原件",decision:"confirmed"};
  assert.equal((await req({authorization:"Bearer "+reader.token},path+"/review","POST",review)).statusCode,403);
  const save=await req(a.headers,path+"/review","POST",review);
  assert.equal(save.statusCode,200,save.body);
  assert.equal((await req(a.headers,path+"/review","POST",review)).statusCode,409);
  assert.equal((await read(a.headers)).orders.length,1);
  assert.equal((await read(b.headers)).items[0].reference,"");
  const input={q,days:1,rival:{explanation:"发布期即将结束",probability:0.25},note:"检验供应商",choice:"采购",assumptions:{build:1,buy:2,partner:3,wait:4,months:12,benefit:6}};
  assert.equal((await req(a.headers,path,"POST",{...input,q:randomUUID()})).statusCode,409);
  const created=await req(a.headers,path,"POST",input);
  assert.equal(created.statusCode,200,created.body);
  const id=created.json().id,close=path+"/"+id+"/close",outcome={actual:5,note:"继续观察"};
  assert.equal((await read(b.headers)).cases.length,0);
  assert.equal((await req(b.headers,close,"POST",outcome)).statusCode,404);
  assert.equal((await req(a.headers,close,"POST",outcome)).statusCode,409);
  await sql`UPDATE decision_cases SET created_at=now()-interval '3 days',due_at=now()-interval '1 day' WHERE id=${id}`;
  assert.equal((await req(a.headers,close,"POST",outcome)).statusCode,200);
  assert.equal((await read(a.headers)).cases[0].outcome.event,1);
  assert.equal((await read(a.headers)).cases[0].outcome.rivalLoss,0.5625);
  assert.equal((await req(a.headers,close,"POST",outcome)).statusCode,404);
  await sql`UPDATE publications SET eligible=false WHERE source_id=${q}`;
  assert.equal((await read(a.headers)).total,0);
  assert.equal((await req(a.headers,path+"/review","POST",review)).statusCode,409);
});

test("deep research isolates jobs, charges the caller, validates references and drops withdrawn evidence",async t=>{
  const a=await createTeam("深度甲",30000),b=await createTeam("深度乙",0);
  const reader=await provision(a.id,"只读","reader");
  const name="QuasarTest",id=randomUUID(),url="https://example.org/"+id;
  const real="QuasarTest 公开发布了一个光学模型。";
  const remote=await stub(async hit=>{
    const data=hit===1?{terms:[name]}:hit===2?{claims:[
      {kind:"事实",text:real,refs:["E1"]},
      {kind:"事实",text:"QuasarTest 获得 740 万美元",refs:["E1"]},
      {kind:"事实",text:"QuasarTest 合作方 ExampleAI",refs:["E1"]},
      {kind:"事实",text:"伪造文档",refs:["E80"]},
      {kind:"对比",text:"两方均已发布",refs:["E1","E1"]},
      {kind:"推断",text:"证据不足的推断",refs:["E1"]}
    ]}:{supported:[0]};
    return {choices:[{message:{content:JSON.stringify(data)}}],usage:{total_tokens:18}};
  });
  t.after(()=>remote.close());
  for(const [k,value] of Object.entries({COLLECT_ENABLED:"true",LLM_API_KEY:"test-only",LLM_MODEL:"research-test",
    TEAM_MODEL_TOKEN_CEILINGS:'{"llm/research-test":2500}',LLM_BASE_URL:remote.url})){
    const old=process.env[k];process.env[k]=value;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'公开测试','rss','{}')`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,body_text,body_status,discovered_at,timeline_at)
    VALUES(${id},${id},${id},${url},${name},${real},'ok',now(),now())`;
  await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
    VALUES(${id},${name},'绝不能当原文的摘要',${id},'news',${url},now(),now(),now(),now(),true,false,now())`;
  const base="/api/team/investigations",task={kind:"research",query:name,scope:"public",knowledge:false};
  assert.equal((await req({authorization:"Bearer "+reader.token},base,"POST",task)).statusCode,403);
  assert.equal((await req(a.headers,base,"POST",{...task,knowledge:true})).statusCode,400);
  const start=await req(a.headers,base,"POST",task);
  assert.equal(start.statusCode,202,start.body);
  const boss=await getBoss(),[job]=await boss.fetch<Investigation>(QUEUES.investigate);
  assert.ok(job&&job.data.kind==="research"&&job.id===start.json().id);
  const data=await investigate(job.data);
  await boss.complete(QUEUES.investigate,job.id,data);
  const path=base+"/"+job.id;
  const read=async()=> (await req(a.headers,path)).json().result;
  assert.equal((await req(b.headers,path)).statusCode,404);
  const out=await read();
  assert.equal(out.claims.length,1,JSON.stringify(out));
  assert.equal(out.refs[0].quote,real);
  assert.equal(out.refs[0].url,url);
  assert.equal((await req(b.headers,path+"/report","POST")).statusCode,404);
  for(let i=0;i<2;i++)assert.equal((await req(a.headers,path+"/report","POST")).json().id,job.id);
  const saved=(await req(a.headers,"/api/team/reports/"+job.id)).json();
  assert.equal(saved.revisions.length,1);assert.ok(saved.revisions[0].body.includes(real));
  assert.equal((await req(b.headers,"/api/team/reports/"+job.id)).statusCode,404);
  assert.equal((await teamBalance(a.id)).spent,54);
  assert.equal(remote.hits(),3);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  const after=await read();
  assert.equal((await req(a.headers,path+"/report","POST")).statusCode,409);
  assert.equal(after.claims.length,0);assert.equal(after.refs.length,0);
  assert.ok(!JSON.stringify(after).includes(real));
  assert.equal(remote.hits(),3);
});

test("verified URL leads are labeled only in the owning full pack and disappear on withdrawal", async()=>{
  const a=await createTeam("线索甲",0),b=await createTeam("线索乙",0);
  const source="rss-the-next-platform",id="index-only-next",title="Accelerator memory",url="https://www.nextplatform.com/2026/12/15/memory";
  await sql`INSERT INTO sources(id,name,kind,config) VALUES (${source},'The Next Platform','rss','{"publisherIndexes":true}')`;
  const evidence={original:url,google:{url:"https://news.google.com/rss/articles/example"},
    hn:{"1":{url:"https://news.ycombinator.com/item?id=1"}}};
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,processing_state,body_status,raw)
    VALUES(${id},${source},${id},${url},${title},now(),now(),'analyzed','unconfirmed',${sql.json({publisherEvidence:evidence})})`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,sort_at,eligible,selected,visible_after)
    VALUES(${id},${title},${source},'news',${url},now(),now(),now(),false,false,now())`;
  const draft={name:"算力观察",industry:null,terms:[],sources:[source],watches:[],articles:[]};
  const pack=async(full_feed:boolean)=>(await req(a.headers,"/api/team/packs","POST",{...draft,full_feed})).json().id;
  const full=await pack(true),normal=await pack(false);
  const read=async(owner:typeof a,watch:string)=>(await req(owner.headers,"/api/team/stream?watch="+watch)).json().items;
  const hits=await read(a,full);
  assert.equal(hits.length,1);assert.match(hits[0].title,/标题线索/);
  assert.equal(hits[0].url,url);assert.equal(hits[0].published,null);
  assert.deepEqual(await read(a,normal),[]);assert.deepEqual(await read(b,full),[]);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  assert.deepEqual(await read(a,full),[]);
});

test("采集契约、复用、权限收回和回溯断点",async()=>{
  const {compile,queryInput,day}=await import("@aihot/backend/sources/queries");
  const {advance,activate,initial,previewQuery,runPage,planStatus}=await import("@aihot/backend/sources/plans");
  const {savePackTx}=await import("@aihot/backend/teams/packs");
  const a=await createTeam(randomUUID(),100),b=await createTeam(randomUUID(),100);
  const stars={field:"stars",op:"gte",value:"500"};
  const where={op:"AND",children:[stars,{op:"OR",children:[{field:"title",op:"contains",value:"robot"},
    {op:"NOT",children:[{field:"excerpt",op:"contains",value:"draft"}]}]}]};
  const spec=queryInput.parse({operation:"Q04",from:"2024-01-01",share:true,where});
  const c=compile(spec);
  assert.match(c.request(initial(spec).windows[0]).searchParams.get("q")!,/stars:>=500/);
  assert.equal(c.explain.local.length,2);
  assert.ok(compile(spec,["created"]).explain.unsupported.length);
  const bad=compile({...spec,where:{...stars,field:"商业化成熟度",op:"gte"}});
  assert.throws(()=>bad.request(initial(spec).windows[0]));
  const data=(n:number)=>({id:n,full_name:"org/robot"+n,owner:{login:"org"},description:"",html_url:"https://github.com/org/robot"+n,
    created_at:"2024-01-01T00:00:00Z",pushed_at:"2024-01-03T00:00:00Z",stargazers_count:n,language:"Python"});
  let reads=0;
  const read=async()=>{reads++;return JSON.stringify({total_count:2,incomplete_results:false,items:[data(500),data(499)]});};
  const draft={name:"包",industry:null,terms:[],articles:[],sources:[],full_feed:true};
  async function subscribe(team:typeof a,share:boolean){
    const job={member:team.memberId,team:team.id,spec:{...spec,share}};
    const trial=await previewQuery(job,read);
    assert.equal(trial.matched,1);
    await assert.rejects(()=>sql.begin(tx=>activate(tx,{...job,spec:{...job.spec,hours:2}},trial.receipt)));
    return sql.begin(async tx=>{
      const id=await activate(tx,job,trial.receipt);
      for(const name of ["一","二"])await savePackTx(tx,job.member,{...draft,name,watches:[id]});
      return id;
    });
  }
  const w=await subscribe(a,true),other=await subscribe(b,true);
  assert.notEqual(w,other);
  assert.equal((await sql`SELECT * FROM collection_plans`).length,1);
  reads=0;
  const fail=await runPage(async()=>{throw Error("timeout")});
  assert.equal(fail?.state,"failed");
  await sql`UPDATE collection_plans SET next_run=now()`;
  const ok=await runPage(read);
  assert.equal(ok?.page,1);assert.equal(ok?.added,1);assert.equal(reads,1);
  assert.equal((await sql`SELECT * FROM watch_evidence WHERE watch_id=ANY(${[w,other]}::uuid[]) AND observed_at<'2024-01-02'`).length,2);
  assert.equal((await planStatus(a.memberId))[0].packs!.length,2);
  await sql`DELETE FROM member_source_packs WHERE member_id=${a.memberId} AND name='一'`;
  assert.equal((await planStatus(a.memberId))[0].packs!.length,1);
  const revoke=await req(admin,"/api/admin/collectors/"+a.id,"PATCH",{operation:"Q04",fields:["created"],enabled:true});
  assert.equal(revoke.statusCode,200,revoke.body);
  assert.equal((await planStatus(a.memberId))[0].paused,true);
  assert.equal((await planStatus(b.memberId))[0].paused,false);
  assert.equal((await req(b.headers,"/api/team/collections/explain","POST",spec)).json().unsupported.length,0);
  await sql`UPDATE collection_plans SET next_run=now(),last_full=now()-interval '8 days'`;
  const rescan=await runPage(async()=>JSON.stringify({total_count:2,incomplete_results:false,items:[data(500),{...data(499),stargazers_count:505}]}));
  assert.equal(rescan?.phase,"revision");assert.equal(rescan?.added,1);
  assert.equal((await sql`SELECT * FROM watch_evidence WHERE watch_id=${w}`).length,1);
  assert.equal((await sql`SELECT * FROM watch_evidence WHERE watch_id=${other}`).length,2);
  await subscribe(b,false);
  assert.equal((await planStatus(a.memberId)).length,1);
  assert.equal((await planStatus(b.memberId)).length,2);
  const tools=(await req(admin,"/api/admin/collectors")).json().operations;
  assert.equal(Object.keys(tools).length,39);
  assert.match(tools.D19.name,/Firecrawl/);
  const cursor=initial(spec);
  assert.equal(advance(cursor,spec,{total:1001,items:[],incomplete:false}).windows.length,2);
  const half=advance(cursor,spec,{total:1001,items:[],incomplete:false}).windows;
  assert.equal(half[0].hi+day,half[1].lo);
  const repo=queryInput.parse({operation:"D17",from:"2024-01-01",where:{field:"repo",op:"eq",value:"org/repo"}});
  const cap={total:null,incomplete:false,items:Array(100).fill({})};
  const page=advance(initial(repo),repo,cap);
  assert.equal(advance(page,repo,cap).split,true);
  assert.throws(()=>advance({...page,windows:[{lo:0,hi:0,page:1}]},repo,cap),/截断/);
});

test("试采到保存原子生效，试采归属、回溯和修订版本可追溯",async()=>{
  const {previewQuery,runPage}=await import("@aihot/backend/sources/plans");
  const {queryInput}=await import("@aihot/backend/sources/queries");
  const {identityKeyForUrl}=await import("@aihot/backend/lib/url");
  assert.equal(identityKeyForUrl("http://arxiv.org/pdf/2503.00258v2.pdf"),identityKeyForUrl("https://arxiv.org/abs/2503.00258"));
  const a=await createTeam(randomUUID(),100),b=await createTeam(randomUUID(),100);
  const spec=queryInput.parse({operation:"Q02",from:"2025-03-01",through:"2025-03-02",where:{field:"cat",op:"eq",value:"cs.AI"}});
  const read=(v:number)=>async()=>`<feed xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>1</opensearch:totalResults>
    <entry><id>http://arxiv.org/abs/2503.00258v${v}</id><title>Test</title><summary>摘要</summary>
    <published>2025-03-01T19:00:00Z</published><updated>2025-03-02T19:00:00Z</updated></entry></feed>`;
  const old=process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED="true";
  try{
    await sql`UPDATE collection_plans SET next_run=NULL`;
    const submit=await req(a.headers,"/api/team/investigations","POST",{kind:"collection",spec});
    assert.equal(submit.statusCode,202,submit.body);
    const boss=await getBoss();
    const job=(await boss.fetch<Investigation>(QUEUES.investigate,{batchSize:100})).find(j=>j.id===submit.json().id);
    assert.ok(job&&job.data.kind==="collection");
    await boss.complete(QUEUES.investigate,job.id,await previewQuery(job.data,read(1)));
    const payload={pack:{name:"论文",industry:null,articles:[],watches:[],sources:[],terms:[]},jobs:[job.id],confirmed:true};
    const path="/api/team/collections/save";
    assert.equal((await req(b.headers,path,"POST",payload)).statusCode,409);
    assert.equal((await req(a.headers,path,"POST",{...payload,pack:{...payload.pack,name:""}})).statusCode,400);
    assert.equal((await req(a.headers,"/api/team/watches")).json().length,0);
    const saved=await req(a.headers,path,"POST",payload);
    assert.equal(saved.statusCode,200,saved.body);
    assert.equal((await req(a.headers,path,"POST",payload)).statusCode,409);
    assert.equal((await runPage(read(1)))?.added,1);
    await sql`UPDATE collection_plans SET next_run=now() WHERE spec->>'operation'='Q02'`;
    assert.equal((await runPage(read(2)))?.revised,1);
    const status=(await req(a.headers,"/api/team/collections")).json();
    assert.deepEqual(status.items[0].versions.map((v:{version:string})=>v.version),["2","1"]);
    assert.equal((await req(b.headers,"/api/team/collections")).json().items.length,0);
  }finally{if(old===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=old;}
});

test("same-fact coverage retains citations across periods and only a new fact in the same story alerts",async()=>{
  const account=await createTeam("复核事实",0);
  const src="delivery-syndication";
  await sql`INSERT INTO sources(id,name,kind,config) VALUES (${src},'研报','rss','{}')`;
  const [story]=await sql`INSERT INTO stories(public_id,title) VALUES(gen_random_uuid(),'产业验证') RETURNING id`;
  const facts=await sql`INSERT INTO facts(public_id,story_id,title) VALUES ('th-f-1',${story!.id},'签约'),('th-f-2',${story!.id},'投产') RETURNING id`;
  async function add(id:string,fact:number,at:Date){
    const url="https://example.org/"+id;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
      VALUES(${id},${src},${id},${url},${id},${at},${at})`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after,story_id,fact_id)
      VALUES(${id},${id},${src},'news',${url},${at},${at},${at},${at},true,true,now()-interval '1 minute',${story!.id},${fact})`;
  }
  await add("th-original",facts[0]!.id,new Date(Date.now()-60000));
  await add("th-copy",facts[0]!.id,new Date(Date.now()-50000));
  const pack=(await req(account.headers,"/api/team/packs","POST",{name:"跟进",industry:null,terms:[],sources:[src],watches:[],articles:[]})).json();
  const created=await req(account.headers,"/api/team/deliveries/"+pack.id,"POST",{version:1,cadence:"day",hour:9,minute:0});
  assert.equal(created.json().hits,1,created.body);
  const read=async(id:string)=>(await req(account.headers,"/api/team/editions/"+id)).json();
  assert.equal((await read(created.json().id))[0].citations.length,1);
  await add("th-followup",facts[0]!.id,new Date());
  await add("th-new",facts[1]!.id,new Date());
  await sql`UPDATE pack_monitors SET cutoff=now()-interval '1 second',due=now()+interval '1 second' WHERE pack_id=${pack.id}`;
  await dueDeliveries(new Date(Date.now()+3000));
  const issues=(await req(account.headers,"/api/team/deliveries")).json().editions;
  assert.equal(issues.length,2);
  assert.equal(issues[0].hits,1);
  assert.equal((await read(issues[0].id))[0].is_update,true);
  assert.equal((await read(created.json().id))[0].citations.length,2);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id='th-followup'`;
  assert.equal((await read(created.json().id))[0].citations.length,1);
  const change=async(paused:boolean,review=false)=>(await req(account.headers,"/api/team/deliveries/"+pack.id,"PATCH",{paused,review})).json();
  assert.equal((await change(true)).paused,true);
  const [extra]=await sql`INSERT INTO facts(public_id,story_id,title) VALUES ('th-f-3',${story!.id},'扩产') RETURNING id`;
  await add("th-sleep",extra!.id,new Date(Date.now()-2000));
  await sql`UPDATE pack_monitors SET slept_at=now()-interval '3 seconds',due=now()-interval '1 second' WHERE pack_id=${pack.id}`;
  assert.equal((await change(true)).paused,true);
  await dueDeliveries();
  const wake=await change(false,true);
  assert.equal((await read(wake.edition))[0].url,"https://example.org/th-sleep");
  assert.equal((await change(false,true)).edition,undefined);
  const state=async()=>(await req(account.headers,"/api/team/deliveries")).json();
  const review=(await state()).editions.find((e:{id:string})=>e.id===wake.edition);
  assert.equal(review.unread,false);
  assert.equal(review.review,true);
  await change(true);
  await sql`UPDATE pack_monitors SET due=now()-interval '1 day' WHERE pack_id=${pack.id}`;
  assert.equal((await change(false)).edition,undefined);
  const [reset]=await sql`SELECT due>now() AS future,slept_at,cutoff FROM pack_monitors WHERE pack_id=${pack.id}`;
  assert.equal(reset!.future,true);
  assert.equal(reset!.slept_at,null);
  assert.equal((await state()).editions.length,3);
  const streak=async()=>(await sql`SELECT unread_streak,unread_since,paused FROM pack_monitors WHERE pack_id=${pack.id}`)[0]!;
  assert.equal((await streak()).unread_streak,0);
  const tick=new Date();
  for(let i=0;i<3;i++){
    const [update]=await sql`INSERT INTO facts(public_id,story_id,title) VALUES (${"auto-"+i},${story!.id},'进展') RETURNING id`;
    await add("th-auto-"+i,update!.id,tick);
    await sql`UPDATE pack_monitors SET cutoff=${new Date(+tick-1)},due=${new Date(+tick+100+i)} WHERE pack_id=${pack.id}`;
    await dueDeliveries(new Date(+tick+100+i));
  }
  assert.equal((await streak()).unread_streak,3);
  await dueDeliveries(new Date(+tick+6*86400000));
  assert.equal((await streak()).paused,false);
  assert.equal((await streak()).unread_streak,3);
  await req(account.headers,"/api/team/editions/"+issues[0].id+"/read","POST",{});
  assert.equal((await streak()).unread_streak,0);
  assert.equal((await streak()).unread_since,null);
  await sql`UPDATE pack_monitors SET unread_since=${tick},unread_streak=2 WHERE pack_id=${pack.id}`;
  await dueDeliveries(new Date(+tick+7*86400000));
  assert.equal((await streak()).paused,false);
  await sql`UPDATE pack_monitors SET unread_streak=3 WHERE pack_id=${pack.id}`;
  await dueDeliveries(new Date(+tick+7*86400000));
  assert.equal((await streak()).paused,true);
  await change(false);
  await dueDeliveries();
  assert.equal((await streak()).paused,false);
});

test("featured subscriptions, snapshots, refiltering and downstream bindings preserve account boundaries",async()=>{
  const {syncFeatured,materializePacks}=await import("@aihot/backend/teams/lifecycle");
  const a=await createTeam("订阅测试",0),b=await createTeam("分离",0);
  const base="/api/team/",path=base+"packs";
  for(const id of ["life-a","life-b"]){
    await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},${id},'rss','{}')`;
    const url="https://example.org/"+id;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
      VALUES(${id},${id},${id},${url},${id},now(),now())`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
      VALUES(${id},${id},${id},'news',${url},now(),now(),now(),now(),true,true,now()-interval '1 minute')`;
  }
  await sql`INSERT INTO pool_labels(source_id,industries) VALUES('life-a','{生命周期}')`;
  const library=async()=>(await req(a.headers,path)).json();
  const preset=(await library()).featured.find((p:{name:string})=>p.name==="生命周期");
  const input={key:preset.key,schedule:{version:1,cadence:"day",hour:9,minute:0}};
  const before=await req(a.headers,base+"presets/preview","POST",input);
  assert.equal(before.json().hits,1,before.body);
  assert.equal((await library()).items.length,0);
  const follow=()=>req(a.headers,base+"presets/subscribe","POST",input);
  const first=await follow();
  assert.equal(first.json().hits,1,first.body);
  assert.equal((await follow()).statusCode,409);
  assert.equal((await library()).items.length,1);
  const {id}=(await library()).items[0];
  const draft={name:"独立包",industry:null,full_feed:true,sources:["life-a"],terms:[],articles:[],watches:[]};
  const other=(await req(a.headers,path,"POST",draft)).json();
  await sql`INSERT INTO pool_labels(source_id,industries) VALUES('life-b','{生命周期}')`;
  await syncFeatured();await syncFeatured();
  const items=(await library()).items;
  const updated=items.find((p:{id:string})=>p.id===id);
  assert.deepEqual(updated.subscription.notice.added,["life-b"]);
  assert.equal(updated.version,2);
  assert.equal(items.find((p:{id:string})=>p.id===other.id).version,1);
  const endpoint=path+"/"+id;
  const changes=(await req(a.headers,endpoint+"/refilter?version=1&days=7")).json();
  assert.equal(changes.added,1,JSON.stringify(changes));
  assert.equal((await req(b.headers,endpoint+"/refilter?version=1&days=7")).statusCode,404);
  const impact=async()=>(await req(a.headers,endpoint+"/impact")).json();
  const stamp=(await impact()).stamp;
  const dep=base+"dependencies";
  const data={name:"关联测试",kind:"brief",packs:[id,other.id]};
  assert.equal((await req(b.headers,dep,"POST",data)).statusCode,409);
  assert.equal((await req(a.headers,dep,"POST",data)).statusCode,200);
  const kb=(await req(a.headers,dep,"POST",{...data,kind:"library",packs:[id]})).json();
  await materializePacks();await materializePacks();
  const list=async()=>(await req(a.headers,dep)).json();
  const output=(await list()).find((p:{id:string})=>p.id===kb.id).outputs[0];
  assert.equal(output.hits,2);
  const unified=base+"search";
  const result=await req(a.headers,unified,"POST",{q:"life-a"});
  assert.equal(result.statusCode,200,result.body.slice(0,500));
  assert.equal(result.json().news.total,1);
  assert.equal(result.json().knowledge.total,1);
  assert.ok(result.json().market.sources.some((s:{id:string})=>s.id==="life-a"));
  assert.equal((await req(a.headers,unified,"POST",{q:"life-a",scope:"task",task:id})).json().news.total,1);
  assert.equal((await req(b.headers,unified,"POST",{q:"life-a",scope:"task",task:id,library:kb.id})).json().news.total,0);
  assert.equal((await req(b.headers,unified,"POST",{q:"life-a",library:kb.id})).json().knowledge.total,0);
  assert.equal((await req(b.headers,unified,"POST",{q:"life-a",scope:"mine"})).json().news.total,0);
  assert.equal((await req(a.headers,unified,"POST",{q:"life-a",scope:"mine",order:"new"})).json().news.total,1);
  const history=dep+"/"+kb.id+"?day="+output.bucket;
  assert.equal((await req(b.headers,history)).json().length,0);
  assert.equal((await req(a.headers,endpoint,"PATCH",{version:2,pack:draft,impact:stamp})).statusCode,409);
  assert.equal((await req(a.headers,endpoint,"PATCH",{version:2,pack:draft,impact:(await impact()).stamp})).statusCode,200);
  assert.equal((await library()).items.find((p:{id:string})=>p.id===id).subscription,null);
  assert.equal((await req(a.headers,endpoint,"DELETE",{version:3,monitoring:true,notes:0,impact:(await impact()).stamp})).statusCode,200);
  assert.equal((await list()).find((p:{id:string})=>p.id===kb.id).paused,true);
  assert.deepEqual((await list()).find((p:{kind:string})=>p.kind==="brief").pack_ids,[other.id]);
  assert.equal((await req(a.headers,history)).json().length,2);
});

test("an address held in a pack needs the matching admin proof and cannot broaden the pack while pending",async()=>{
  const {trialDemand}=await import("@aihot/backend/teams/demand");
  const a=await createTeam("核验完整流程",0),b=await createTeam("独立申请",0);
  const [src]=await sql`INSERT INTO sources(id,name,kind,config) VALUES ('demand-qa','验证来源','rss','{}') RETURNING id`;
  const path="/api/team/source-requests";
  const [row]=(await req(a.headers,path,"POST",{urls:["https://example.org/new-provider"]})).json();
  const draft={name:"待审核包",terms:[],industry:null,sources:[],articles:[],watches:[],settings:{requests:[row.id]}};
  assert.equal((await req(b.headers,"/api/team/packs","POST",draft)).statusCode,409);
  const created=await req(a.headers,"/api/team/packs","POST",draft);
  assert.equal(created.statusCode,200,created.body);
  assert.equal((await req(a.headers,"/api/team/watches")).json().length,0);
  const env=process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED="true";
  try{
    await sql`UPDATE source_requests SET created_at='2001-01-01' WHERE id=${row.id}`;
    await trialDemand(async()=>({sourceId:src!.id,name:"验证来源",matched:1,count:1,samples:[],filter:{include:[],exclude:[],assisted:false},
      recommendation:"已收录",reason:"可用",clarification:undefined}));
    const [proof]=await sql`SELECT revision FROM demand_trials WHERE request_id=${row.id}`;
    const review="/api/admin/source-requests/"+row.id;
    assert.equal((await req(admin,review,"PATCH",{action:"approve",revision:randomUUID()})).statusCode,409);
    assert.equal((await req(a.headers,"/api/team/watches")).json().length,0);
    const approved=await req(admin,review,"PATCH",{action:"approve",revision:proof!.revision});
    assert.equal(approved.statusCode,200,approved.body);
    const [pack]=(await req(a.headers,"/api/team/packs")).json().items;
    assert.equal(pack.id,created.json().id);assert.equal(pack.version,2);
    assert.equal(pack.watches.length,1);
    assert.deepEqual(pack.settings.requests,[]);
    assert.equal((await req(a.headers,"/api/team/deliveries")).json().tasks.length,0);
  }finally{if(env===undefined)delete process.env.COLLECT_ENABLED;else process.env.COLLECT_ENABLED=env;}
});

test("natural language assistance only describes supported and permitted fields for the selected tool",async()=>{
  const {assistFields}=await import("../packages/backend/src/teams/requests.ts");
  const allowed=["language","keyword","all","topic","title","repo","created"];
  assert.deepEqual(Object.keys(assistFields("Q04",allowed)).sort(),["keyword","language","omit","title","topic"]);
  assert.match(assistFields("Q04",allowed).language,/编程语言/);
  assert.deepEqual(Object.keys(assistFields("Q02",allowed)).sort(),["all","omit","title"]);
  assert.deepEqual(Object.keys(assistFields("D17",["repo","omit"])),["repo"]);
  assert.deepEqual(assistFields("Q04",[]),{});
});

test("assisted forms accept absent dates without discarding unknown constraints",async()=>{
  const {assistedForm}=await import("../packages/backend/src/teams/requests.ts");
  const answer={fields:[{field:"language",value:"Python"}],unresolved:[]};
  assert.deepEqual(assistedForm.parse({...answer,from:null}),{...answer,from:"",through:""});
  for(const extra of [{through:"tomorrow"},{from:"2026-02-31"},{until:"2026-02-25"}])
    assert.equal(assistedForm.safeParse({...answer,...extra}).success,false);
});

test("only the latest ten submitted keywords survive, never filters or another account's history",async()=>{
  const a=await createTeam("搜索历史",0),b=await createTeam("搜索隔离",0);
  const path="/api/team/search",history=path+"/history";
  const run=(q:string,extra={})=>req(a.headers,path,"POST",{q,...extra});
  for(let j=0;j<11;j++)assert.equal((await run("词"+j)).statusCode,200);
  await run(" 词5 ");
  await run("筛选",{section:"news",scope:"mine"});
  const list=(await req(a.headers,history)).json();
  assert.deepEqual(list,["词5","词10","词9","词8","词7","词6","词4","词3","词2","词1"]);
  assert.deepEqual((await req(b.headers,history)).json(),[]);
  await req(b.headers,history,"POST",{clear:true});
  assert.equal((await req(a.headers,history,"POST",{})).statusCode,400);
  assert.deepEqual((await req(a.headers,history,"POST",{remove:"词5"})).json(),list.slice(1));
  await req(a.headers,history,"POST",{clear:true});
  assert.deepEqual((await req(a.headers,history)).json(),[]);
});

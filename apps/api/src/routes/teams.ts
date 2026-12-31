import {searchInput,workspaceQuery,searchHistory,forgetInput,forgetSearch} from "@aihot/backend/teams/search";
import {myRequests,capabilities,adminDemands,reviewDemand,needsReview} from "@aihot/backend/teams/demand";
import {featured,subscribe,subscribeInput,refilter,binding,bind,dependencies,readOutput} from "@aihot/backend/teams/lifecycle";
import {catalogueSearch} from "@aihot/backend/teams/recommendations";
import {markEditionRead,changeDelivery,deliveryInput,deliveryPreview,deliveries,startDelivery,readEdition} from "@aihot/backend/teams/delivery";
import {readResearch,researchInputSchema} from "@aihot/backend/teams/deep-research";
import {decisions,decisionQuery,reviewDeal,reviewCommercial,freezeDecision,closeDecision,caseInput,closeInput} from "@aihot/backend/teams/decisions";
import {atlas,atlasQuery} from "@aihot/backend/teams/atlas";
import { traces } from "@aihot/backend/research/traces";
import { randomUUID } from "node:crypto";
import type { FastifyInstance,FastifyRequest,FastifyReply } from "fastify";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { actorOf } from "@aihot/backend/admin/auth";
import { audit,Conflict } from "@aihot/backend/audit";
import { QUEUES,enqueue,ensureQueue,getBoss } from "@aihot/backend/jobs/queue";
import { authenticateMember,issueMember,loginInput,loginMember,logoutMember,memberInput,memberUsername,memberPassword,monthlyLimit,privateSources,resetMemberPassword,sourceInput,teamName,type TeamMember } from "@aihot/backend/teams/workspace";
import { teamBalance,TeamBudgetError } from "@aihot/backend/teams/budget";
import { recentReports,readReport,editInput,reviseReport,researchInput,type ResearchJob } from "@aihot/backend/research/reports";
import { copyEdition,listEditions } from "@aihot/backend/research/editions";
import { compareReports,relatedEvidence } from "@aihot/backend/research/compare";
import { reportWord } from "@aihot/backend/research/word";
import { intake } from "@aihot/backend/teams/intake";
import { industryLedger,industryQuery } from "@aihot/backend/teams/industry";
import { dashboard,review,reviewInput } from "@aihot/backend/teams/knowledge";
import { inbox,decide,requireVerified } from "@aihot/backend/teams/candidates";
import {activate,explain,planStatus} from "@aihot/backend/sources/plans";
import {queryInput,schemas} from "@aihot/backend/sources/queries";
import {collectorReport} from "@aihot/backend/sources/catalog";
import {confirmTx} from "@aihot/backend/teams/monitors";
import {assistInput,requestSources,addresses,localQuery} from "@aihot/backend/teams/requests";
import {restorePack,packImpact,deletePack,shortlist,markSource,packInput,savePackTx,packNews,packs,revision,savePack} from "@aihot/backend/teams/packs";
import { proactive,recommendPack } from "@aihot/backend/teams/recommendations";
import { approveSearch,prepareReview,searchQuery } from "@aihot/backend/teams/search-review";
import { connectors } from "@aihot/backend/teams/discovery";
import { follow, confirm, watches, saveNote, type Investigation, type Preview } from "@aihot/backend/teams/monitors";
import { packBrief,savePackNote,trialPack, sourceReport, pool, publicStream, stream, monitorPulse } from "@aihot/backend/publication/monitor";
import { sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";

const uuid=(req:FastifyRequest,key="id")=>z.uuid().parse((req.params as Record<string,string>)[key]);
type Handler=(m:TeamMember,req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>;
function teamRoute(fn:Handler,readOnly=false) {
  return async (req:FastifyRequest,reply:FastifyReply)=>{
    reply.header("Cache-Control","private, no-store");
    const problem=(status:number,code:string,detail:string)=>sendProblem(req,reply,{status,code,detail});
    const member=await authenticateMember(req.headers.authorization);
    if (!member) return problem(401,"unauthorized","请重新登录团队账号");
    if (!readOnly && req.method!=="GET" && req.method!=="HEAD" && member.role!=="editor") return problem(403,"forbidden","需要团队编辑权限");
    try {
      const value=await fn(member,req,reply);
      return value==null ? problem(404,"not_found","记录不存在") : value;
    } catch(error) {
      if (error instanceof z.ZodError) return problem(400,"invalid_request","请检查输入字段");
      if (error instanceof Conflict) return problem(409,"conflict",error.message);
      if (error instanceof TeamBudgetError) return problem(429,"team_budget",error.message);
      if ((error as {statusCode?:number}).statusCode===400) return problem(400,"invalid_request","参数无效");
      throw error;
    }
  };
}

async function investigation(m:TeamMember,req:FastifyRequest) {
  await ensureQueue(QUEUES.investigate);
  const job=await (await getBoss()).getJobById<Investigation>(QUEUES.investigate,uuid(req));
  if (!job || job.data.member!==m.id || job.data.team!==m.team_id || +job.createdOn<Date.now()-1800000) return null;
  return job;
}

export function registerTeams(app:FastifyInstance) {
  app.post("/api/team/login",async(req,reply)=>{
    reply.header("Cache-Control","private, no-store");
    try {
      const {username,password}=loginInput.parse(req.body);
      const session=await loginMember(username,password);
      if (!session) return sendProblem(req,reply,{status:401,code:"invalid_credentials",detail:"账号或密码错误"});
      const m=session.member;
      return {token:session.token,account:{team:m.team_name,name:m.name,username:m.username,role:m.role,budget:await teamBalance(m.team_id)}};
    } catch (error) {
      if (error instanceof z.ZodError) return sendProblem(req,reply,{status:400,code:"invalid_request",detail:"请输入账号和密码"});
      throw error;
    }
  });
  app.post("/api/team/logout",async(req,reply)=>{
    reply.header("Cache-Control","private, no-store");
    await logoutMember(req.headers.authorization);
    return {ok:true};
  });
  app.get("/api/team/industry/traces",teamRoute(async(_m,req)=>{
    const {page}=z.object({page:z.coerce.number().int().positive().max(100000).default(1)}).parse(req.query);
    const result=await traces({visible:true,page});
    return {chains:result.rows.flatMap(r=>r.chains),hasMore:result.hasMore};
  }));
  app.get("/api/team/decisions",teamRoute((m,req)=>decisions(m,decisionQuery.parse(req.query))));
  app.post("/api/team/decisions/review",teamRoute((m,req)=>reviewCommercial(m,reviewDeal.parse(req.body))));
  app.post("/api/team/decisions",teamRoute((m,req)=>freezeDecision(m,caseInput.parse(req.body))));
  app.post("/api/team/decisions/:id/close",teamRoute((m,req)=>closeDecision(m,uuid(req),closeInput.parse(req.body))));
  app.get("/api/team/industry/atlas",teamRoute((m,req)=>atlas(m.id,atlasQuery.parse(req.query))));
  app.get("/api/team/industry",teamRoute((m,req)=>industryLedger(m.id,industryQuery.parse(req.query))));
  app.get("/api/team/knowledge",teamRoute(m=>dashboard(m.team_id)));
  app.post("/api/team/knowledge/review",teamRoute((m,req)=>review(m,reviewInput.parse(req.body))));
  app.get("/api/team/watch-addresses",teamRoute(m=>sql`SELECT DISTINCT plan->>'target' AS url
    FROM member_watches WHERE member_id=${m.id} AND kind='address' ORDER BY url`));
  app.get("/api/team/source-report",teamRoute(m=>sourceReport(m.id)));
  app.get("/api/team/discovery",teamRoute(m=>inbox(m.id)));
  app.post("/api/team/candidates/:id/review",teamRoute(async(m,req)=>{
    const review=z.union([
      z.object({decision:z.literal("approved"),confirmed:z.literal(true),url:sourceInput.shape.url}).strict(),
      z.object({decision:z.literal("approved"),confirmed:z.literal(true),sourceId:z.string().min(1)}).strict(),
      z.object({decision:z.literal("rejected")}).strict()
    ]).parse(req.body);
    return decide(m.id,uuid(req),review);
  }));
  app.post("/api/team/watches/:id/discovery",teamRoute(async(m,req)=>{
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(req.body);
    const id=uuid(req);
    return sql.begin(async tx=>{
      if(!(await tx`SELECT 1 FROM member_watches WHERE id=${id} AND member_id=${m.id}
        AND kind='topic' FOR UPDATE`).length)return null;
      if(enabled)await tx`INSERT INTO discovery_topics(watch_id) VALUES(${id}) ON CONFLICT DO NOTHING`;
      else await tx`DELETE FROM discovery_topics WHERE watch_id=${id}`;
      return {enabled};
    });
  }));
  app.get("/api/team/pool",teamRoute(async m=>{
    const sources=await pool();
    return {sources,providers:connectors(m.team_id),suggested:await proactive(m.id,sources)};
  }));
  app.post("/api/team/discovery/from-pack",teamRoute(async(m,req)=>{
    const {term}=z.object({term:z.string().trim().min(2).max(80)}).parse(req.body);
    if(!(await sql`SELECT FROM member_source_packs WHERE member_id=${m.id} AND ${term}=ANY(terms)`).length)return null;
    const watch=await follow(m.id,"topic",term);
    await sql`INSERT INTO discovery_topics(watch_id) VALUES(${watch!.id}) ON CONFLICT DO NOTHING`;
    return watch;
  }));
  app.get("/api/team/packs",teamRoute(async m=>({...await packs(m.id),featured:await featured()})));
  app.get("/api/team/search/history",teamRoute(m=>searchHistory(m.id)));
  app.post("/api/team/search/history",teamRoute((m,req)=>forgetSearch(m.id,forgetInput.parse(req.body)),true));
  app.post("/api/team/search",teamRoute((m,req)=>workspaceQuery(m.id,searchInput.parse(req.body)),true));
  app.post("/api/team/market",teamRoute((m,req)=>catalogueSearch(m.id,z.object({q:z.string().trim().min(1).max(80)}).parse(req.body).q),true));
  app.post("/api/team/presets/preview",teamRoute((m,req)=>subscribe(m.id,subscribeInput.parse(req.body),true)));
  app.post("/api/team/presets/subscribe",teamRoute((m,req)=>subscribe(m.id,subscribeInput.parse(req.body),false)));
  app.post("/api/team/packs/:id/ack",teamRoute(async(m,req)=>{
    const {version}=revision.parse(req.body);
    return (await sql`UPDATE pack_subscriptions x SET notice=NULL FROM member_source_packs p WHERE x.member_id=${m.id}
      AND x.pack_id=${uuid(req)} AND p.member_id=x.member_id AND p.id=x.pack_id AND p.version=${version} RETURNING x.pack_id`)[0];
  }));
  app.get("/api/team/packs/:id/refilter",teamRoute((m,req)=>{
    const v=z.object({version:z.coerce.number().int().positive(),days:z.coerce.number().int().min(1).max(3650),offset:z.coerce.number().int().min(0).default(0)}).parse(req.query);
    return refilter(m.id,uuid(req),v.version,v.days,v.offset);
  }));
  app.get("/api/team/dependencies",teamRoute(m=>dependencies(m.id)));
  app.post("/api/team/dependencies",teamRoute((m,req)=>bind(m.id,binding.parse(req.body))));
  app.get("/api/team/dependencies/:id",teamRoute((m,req)=>{
    const {day,offset}=z.object({day:z.iso.date(),offset:z.coerce.number().int().min(0).default(0)}).parse(req.query);
    return readOutput(m.id,uuid(req),day,offset);
  }));
  app.get("/api/team/pack-news",teamRoute(async(_m,req)=>{
    const {id}=z.object({id:z.string().min(1).max(200)}).parse(req.query);
    return (await packNews([id]))[0];
  }));
  app.get("/api/team/brief",teamRoute((m,req)=>{
    const {pack,day}=z.object({pack:z.uuid(),day:z.iso.date().optional()}).parse(req.query);
    return packBrief(m.id,pack,day);
  }));
  app.post("/api/team/packs/:id/notes",teamRoute((m,req)=>savePackNote(m.id,uuid(req),z.object({
    day:z.iso.date(),packVersion:z.number().int().positive(),version:z.number().int().nonnegative(),
    body:z.string().trim().min(1).max(12000),citations:z.array(z.string().regex(/^[a-f0-9]{32}$/)).max(50)
  }).strict().parse(req.body))));
  app.post("/api/team/packs/preview",teamRoute((m,req)=>trialPack(m.id,packInput.parse(req.body))));
  app.post("/api/team/packs/recommend",teamRoute((m,req)=>{
    const {terms}=z.object({terms:z.array(searchQuery).min(1).max(30)}).strict().parse(req.body);
    return recommendPack(m.id,terms);
  }));
  app.post("/api/team/packs",teamRoute((m,req)=>savePack(m.id,packInput.parse(req.body))));
  app.patch("/api/team/packs/:id",teamRoute((m,req)=>{
    const {version,pack,impact}=revision.extend({pack:packInput,impact:z.string().optional()}).parse(req.body);
    return savePack(m.id,pack,{id:uuid(req),version,impact});
  }));
  app.get("/api/team/packs/:id/impact",teamRoute((m,req)=>packImpact(m.id,uuid(req))));
  app.get("/api/team/pack-history",teamRoute(async(m,req)=>{
    const {id}=z.object({id:z.uuid().optional()}).parse(req.query);
    return sql`SELECT pack_id,version,action,snapshot,notes,recorded_at,restored_from,
      (SELECT name FROM team_members WHERE id=${m.id}) AS actor FROM pack_history
      WHERE member_id=${m.id} AND (${id??null}::uuid IS NULL OR pack_id=${id??null})
      ORDER BY recorded_at DESC LIMIT 100`;
  }));
  app.post("/api/team/packs/:id/restore",teamRoute((m,req)=>{
    const {version,from,impact}=revision.extend({impact:z.string().optional(),from:z.int().positive(),confirmed:z.literal(true)}).parse(req.body);
    return restorePack(m.id,uuid(req),version,from,impact);
  }));
  app.delete("/api/team/packs/:id",teamRoute((m,req)=>{
    const {version,notes,monitoring,impact}=revision.extend({impact:z.string().optional(),notes:z.int().nonnegative(),monitoring:z.boolean().default(false)}).parse(req.body);
    return deletePack(m.id,uuid(req),version,notes,monitoring,impact);
  }));
  app.get("/api/team/shortlist",teamRoute(m=>shortlist(m.id)));
  app.post("/api/team/shortlist",teamRoute((m,req)=>{
    const {id,save}=z.object({id:z.string().min(1).max(200),save:z.boolean()}).parse(req.body);
    return markSource(m.id,id,save);
  }));
  app.post("/api/team/source-requests",teamRoute((m,req)=>requestSources(m.id,addresses.parse(req.body).urls)));
  app.get("/api/team/source-requests",teamRoute(m=>myRequests(m.id)));
  app.get("/api/team/collections/fields",teamRoute(m=>capabilities(m.team_id)));
  app.post("/api/team/collections/local",teamRoute((m,req)=>{
    const {spec,submit}=z.object({spec:queryInput,submit:z.boolean().default(false)}).strict().parse(req.body);
    return localQuery(m,spec,submit);
  }));
  app.get("/api/team/deliveries",teamRoute(m=>deliveries(m.id)));
  app.post("/api/team/deliveries/:id/preview",teamRoute((m,req)=>{
    const {days}=deliveryInput.parse(req.body);
    return deliveryPreview(m.id,uuid(req),days);
  }));
  app.post("/api/team/deliveries/:id",teamRoute((m,req)=>startDelivery(m.id,uuid(req),deliveryInput.parse(req.body))));
  app.patch("/api/team/deliveries/:id",teamRoute(async(m,req)=>{
    const {paused,review}=z.object({paused:z.boolean(),review:z.boolean().default(false)}).strict()
      .refine(v=>!v.paused||!v.review).parse(req.body);
    return changeDelivery(m.id,uuid(req),paused,review);
  }));
  app.get("/api/team/editions/:id",teamRoute((m,req)=>readEdition(m.id,uuid(req),
    z.object({offset:z.coerce.number().int().min(0).max(100000).default(0)}).parse(req.query).offset)));
  app.post("/api/team/editions/:id/read",teamRoute((m,req)=>markEditionRead(m.id,uuid(req))));
  app.get("/api/team/watches",teamRoute(m=>watches(m.id)));
  app.get("/api/team/pulse",teamRoute((m,req)=>{
    const {watch}=z.object({watch:z.uuid().optional()}).parse(req.query);
    return monitorPulse({member:m.id,watch:watch??null});
  }));
  app.get("/api/team/stream",teamRoute(async(m,req)=>{
    const {watch,offset,scope,days}=z.object({
      days:z.coerce.number().int().refine(n=>[0,1,7].includes(n)).default(0),
      watch:z.uuid().optional(),
      offset:z.coerce.number().int().min(0).max(100000).default(0),
      scope:z.enum(["mine","public"]).default("mine")
    }).parse(req.query);
    const hits=scope==="public"?await publicStream(offset):await stream(m.id,watch ?? null,offset,days);
    return {items:hits.slice(0,50),more:hits.length>50};
  }));
  app.post("/api/team/watches",teamRoute(async(m,req)=>{
    const {kind,value}=z.object({kind:z.enum(["topic","source"]),value:z.string().trim().min(1).max(160)}).strict().parse(req.body);
    return follow(m.id,kind,value);
  }));
  app.delete("/api/team/watches/:id",teamRoute(async(m,req)=>
    (await sql`DELETE FROM member_watches WHERE id=${uuid(req)} AND member_id=${m.id} RETURNING id`)[0]));
  app.post("/api/team/watches/:id/share",teamRoute(async(m,req)=>
    (await sql`INSERT INTO shared_watches(watch_id)
      SELECT id FROM member_watches WHERE id=${uuid(req)} AND member_id=${m.id} AND kind='address'
      ON CONFLICT(watch_id) DO UPDATE SET shared_at=now() RETURNING watch_id`)[0]));
  app.get("/api/team/watches/:id/history",teamRoute(async(m,req)=>{
    const id=uuid(req);
    if (!(await sql`SELECT id FROM member_watches WHERE id=${id} AND member_id=${m.id}`).length) return null;
    const [notes,corrections]=await Promise.all([
      sql`SELECT version,body,saved_at FROM watch_notes WHERE watch_id=${id} ORDER BY version DESC LIMIT 30`,
      sql`SELECT n.title,n.url,n.revision,n.excerpt,n.observed_at,p.title AS prior_title,p.excerpt AS prior_excerpt
        FROM watch_evidence n JOIN watch_evidence p ON p.watch_id=n.watch_id AND p.url_key=n.url_key
        AND p.revision=n.revision-1 WHERE n.watch_id=${id} ORDER BY n.observed_at DESC LIMIT 30`
    ]);
    return {notes,corrections};
  }));
  app.post("/api/team/watches/:id/notes",teamRoute((m,req)=>{
    const {version,body}=z.object({version:z.number().int().nonnegative(),body:z.string().trim().min(1).max(8000)}).strict().parse(req.body);
    return saveNote(m.id,uuid(req),version,body);
  }));
  app.post("/api/team/search-reviews",teamRoute(async(m,req)=>{
    const {query}=z.object({query:searchQuery}).strict().parse(req.body);
    if(process.env.COLLECT_ENABLED!=="true"||!connectors(m.team_id).yuanbao)throw new Conflict("元宝搜索暂不可用");
    return prepareReview(m,query);
  }));
  app.post("/api/team/investigations",teamRoute(async(m,req,reply)=>{
    const input=z.union([
      researchInputSchema,assistInput,
      z.object({kind:z.literal("collection"),spec:queryInput}).strict(),
      intake.extend({kind:z.literal("preview"),candidateId:z.uuid().optional()}),
      z.object({kind:z.literal("question"),query:z.string().trim().min(2).max(300),localOnly:z.boolean().optional()}).strict(),
      z.object({kind:z.literal("suggest"),query:searchQuery}).strict(),
      z.object({kind:z.literal("lookup"),provider:z.literal("weknora"),query:searchQuery}).strict(),
      z.object({kind:z.literal("lookup"),provider:z.literal("yuanbao"),query:searchQuery,
        reviewId:z.uuid(),confirmed:z.literal(true)}).strict()
    ]).parse(req.body);
    if (input.kind!=="queryFields" && input.kind!=="suggest" && input.kind!=="question" && process.env.COLLECT_ENABLED!=="true") throw new Conflict("管理员尚未启用采集");
    if (input.kind==="research"&&input.knowledge&&!connectors(m.team_id).weknora)throw new Conflict("团队未连接知识库");
    if (input.kind==="lookup" && !connectors(m.team_id)[input.provider]) throw new Conflict("团队未连接该服务");
    const task:Investigation={...input,member:m.id,team:m.team_id};
    const id=await sql.begin(async tx=>{
      if(task.kind==="preview"&&task.candidateId)await requireVerified(tx,m.id,task.candidateId,task.url);
      if(task.kind==="lookup"&&task.provider==="yuanbao")await approveSearch(tx,task);
      const jobId=await enqueue(QUEUES.investigate,task,{singletonKey:m.id},tx);
      if(!jobId)throw new Conflict("已有任务等待处理");
      return jobId;
    });
    reply.code(202);
    return {id};
  }));
  app.get("/api/team/investigations/:id",teamRoute(async(m,req)=>{
    const job=await investigation(m,req);
    if(job?.data.kind==="research"&&job.state==="completed")
      return {state:job.state,result:await readResearch(job.data,job.output)};
    return job && {state:job.state,result:job.state==="completed"?job.output:null};
  }));
  app.post("/api/team/investigations/:id/report",teamRoute(async(m,req)=>{
    const job=await investigation(m,req);
    if(job?.data.kind!=="research"||job.state!=="completed"||job.data.scope!=="public"||job.data.knowledge||job.data.pack)return null;
    const data=await readResearch(job.data,job.output);
    if(!data?.refs.length)throw new Conflict("引用已失效，请重新研究");
    const id=uuid(req),topic=job.data.query.slice(0,120);
    const evidence=data.refs.map(r=>({channel:r.channel,title:r.title,url:r.url,at:r.at||data.at,
      reference:r.id+" · "+r.version+" · "+r.offset,excerpt:r.quote}));
    const coverage=[...new Set(evidence.map(e=>e.channel))].map(channel=>({channel,status:"ok",count:evidence.filter(e=>e.channel===channel).length}));
    const body=["# "+topic,data.claims.length?"## 引文研判":"资料汇编 · 无可引用的生成研判",
      ...data.claims.map(c=>c.kind+" · "+c.text+" "+c.refs.map(k=>"["+(1+data.refs.findIndex(r=>r.id===k))+"]").join("")),
      "## 保存时的公开证据",...evidence.map((e,n)=>"["+(n+1)+"] "+e.title+" · "+e.channel+" · "+e.reference+"\n"+e.excerpt+"\n"+e.url)].join("\n\n");
    return sql.begin(async tx=>{
      const [added]=await tx`INSERT INTO research_reports(id,team_id,topic,created_by,created_at,coverage,evidence)
        VALUES(${id},${m.team_id},${topic},${m.name},now(),${tx.json(coverage)},${tx.json(evidence)}) ON CONFLICT(id) DO NOTHING RETURNING id`;
      if(added)await tx`INSERT INTO research_revisions(report_id,version,body,author) VALUES(${id},1,${body},${m.name})`;
      return (await tx`SELECT id FROM research_reports WHERE id=${id} AND team_id=${m.team_id}`)[0];
    });
  }));
  app.post("/api/team/investigations/:id/confirm",teamRoute(async(m,req)=>{
    const job=await investigation(m,req);
    if (!job || job.data.kind!=="preview" || job.state!=="completed" || !job.output) return null;
    if(!("sourceId" in job.output))return (await requestSources(m.id,[job.data.url]))[0];
    return confirm(m.id,job.data.url,job.output as Preview,job.data.candidateId);
  }));
  app.get("/api/admin/source-requests",adminHandler(()=>adminDemands()));
  app.patch("/api/admin/source-requests/:id",adminHandler(async(req,_reply,admin)=>{
    const {revision,action}=z.object({revision:z.uuid(),action:z.enum(["approve","reject","retry"])}).strict().parse(req.body);
    const id=uuid(req);
    return sql.begin(async tx=>{
      const row=await reviewDemand(tx,id,revision,action);
      await audit(actorOf(admin),"source.request.review","request:"+id,null,{revision},{action,stage:row.stage},{db:tx});
      return row;
    });
  }));
  app.patch("/api/admin/collectors/:id",adminHandler(async(req,_reply,admin)=>{
    const team=uuid(req),{operation,enabled,fields}=z.object({operation:z.enum(["Q02","Q04","D17"]),enabled:z.boolean(),fields:z.array(z.string()).max(32)}).strict().parse(req.body);
    const schema=schemas[operation];
    if(fields.some(f=>!Object.hasOwn(schema.remote,f)&&!Object.hasOwn(schema.local,f)))throw new Conflict("未知查询字段");
    return sql.begin(async tx=>{
      const [before]=await tx`SELECT * FROM collection_access WHERE team_id=${team} AND operation=${operation} FOR UPDATE`;
      const [row]=await tx`INSERT INTO collection_access(team_id,operation,allowed_fields,enabled)
        VALUES(${team},${operation},${[...new Set(fields)].sort()},${enabled})
        ON CONFLICT(team_id,operation) DO UPDATE SET allowed_fields=excluded.allowed_fields,enabled=excluded.enabled RETURNING *`;
      await audit(actorOf(admin),"collection.access","team:"+team,null,before,row,{db:tx});
      return row;
    });
  }));
  app.get("/api/admin/collectors",adminHandler(()=>collectorReport()));
  app.get("/api/team/collections",teamRoute(async m=>({schemas,items:await planStatus(m.id)})));
  app.post("/api/team/collections/explain",teamRoute(async(m,req)=>(await explain(m.team_id,queryInput.parse(req.body))).explain));
  app.post("/api/team/collections/save",teamRoute(async(m,req)=>{
    if(process.env.COLLECT_ENABLED!=="true")throw new Conflict("管理员尚未启用采集");
    const input=z.object({pack:z.record(z.string(),z.unknown()),jobs:z.array(z.uuid()).min(1).max(12),
      confirmed:z.literal(true),edit:revision.extend({id:z.uuid()}).optional()}).strict().parse(req.body);
    const jobs=await Promise.all(input.jobs.map(id=>investigation(m,{params:{id}} as FastifyRequest)));
    return sql.begin(async tx=>{
      const ids=z.array(z.uuid()).parse(input.pack.watches);
      for(const job of jobs){
        if(!job||job.state!=="completed"||!job.output)throw new Conflict("试采已过期，请重新试采");
        const data=job.data;
        if(data.kind==="preview"){
          if(!("sourceId" in job.output))throw new Conflict("新网址须由管理员核验启用");
          const watch=await confirmTx(tx,m.id,data.url,job.output as Preview,data.candidateId);
          if(!watch)throw new Conflict("该来源已不可用");
          ids.push(watch.id);
        }else if(data.kind==="collection"){
          if(needsReview(data.spec,job.output as Parameters<typeof needsReview>[1]))throw new Conflict("批量采集须由管理员审批");
          const receipt=(job.output as {receipt?:string}).receipt;
          if(!receipt)throw new Conflict("请先取得有效样本");
          ids.push(await activate(tx,data,receipt));
        }else throw new Conflict("无效试采");
      }
      return savePackTx(tx,m.id,packInput.parse({...input.pack,watches:ids}),input.edit);
    });
  }));
  app.get("/api/admin/pool",adminHandler(()=>pool(true)));
  app.patch("/api/admin/pool",adminHandler(async(req,reply,admin)=>{
    const tags=z.array(z.string().trim().min(1).max(60)).max(30).transform(v=>[...new Set(v)]);
    const {id,industries,topics}=z.object({id:z.string().min(1).max(160),industries:tags,topics:tags}).strict().parse(req.body);
    return sql.begin(async tx=>{
      if (!(await tx`SELECT id FROM sources WHERE id=${id} FOR UPDATE`).length)
        return sendProblem(req,reply,{status:404,code:"not_found",detail:"信源不存在"});
      const [before]=await tx`SELECT * FROM pool_labels WHERE source_id=${id}`;
      const [row]=await tx`INSERT INTO pool_labels(source_id,industries,topics) VALUES(${id},${industries},${topics})
        ON CONFLICT(source_id) DO UPDATE SET industries=excluded.industries,topics=excluded.topics,updated_at=now()
        RETURNING *`;
      await audit(actorOf(admin),"pool.label","source:"+id,null,before,row,{db:tx});
      return row;
    });
  }));
  app.get("/api/team",teamRoute(async m=>({team:m.team_name,name:m.name,username:m.username,role:m.role,budget:await teamBalance(m.team_id)})));
  app.get("/api/team/sources",teamRoute(m=>privateSources(m.team_id)));
  app.post("/api/team/sources",teamRoute(async(m,req)=>{
    const {name,url}=sourceInput.parse(req.body);
    const [row]=await sql`INSERT INTO team_sources(team_id,name,url) VALUES(${m.team_id},${name},${new URL(url).href})
      ON CONFLICT(team_id,url) DO UPDATE SET name=excluded.name RETURNING id,name,url`;
    return row;
  }));
  app.delete("/api/team/sources/:id",teamRoute(async(m,req)=>(await sql`DELETE FROM team_sources WHERE id=${uuid(req)} AND team_id=${m.team_id} RETURNING id`)[0] ??
    (await sql`DELETE FROM shared_watches sh USING member_watches w,team_members tm
      WHERE sh.watch_id=${uuid(req)} AND sh.watch_id=w.id AND w.member_id=tm.id AND tm.team_id=${m.team_id} RETURNING sh.watch_id`)[0]));
  app.get("/api/team/reports",teamRoute(m=>recentReports(m.team_id)));
  app.get("/api/team/reports/:id",teamRoute((m,req)=>readReport(uuid(req),m.team_id)));
  app.post("/api/team/reports/:id/revisions",teamRoute((m,req)=>reviseReport(uuid(req),editInput.parse(req.body),m.name,m.team_id)));
  app.get("/api/team/reports/:id/word/:version",teamRoute(async(m,req,reply)=>{
    const id=uuid(req),version=z.coerce.number().int().positive().parse((req.params as Record<string,string>).version);
    const report=await readReport(id,m.team_id),rev=report?.revisions.find(r=>r.version===version);
    if (!report || !rev) return null;
    return reply.header("Content-Disposition",'attachment; filename="report-'+id+'-v'+version+'.docx"')
      .type("application/vnd.openxmlformats-officedocument.wordprocessingml.document").send(reportWord(rev.body,report.evidence,version));
  }));
  app.get("/api/team/editions",teamRoute(()=>listEditions()));
  app.post("/api/team/editions",teamRoute((m,req)=>{
    const {kind,key}=z.object({kind:z.enum(["daily","weekly","monthly"]),key:z.string().regex(/^[0-9Ww-]{6,12}$/)}).strict().parse(req.body);
    return copyEdition(kind,key,m.name,m.team_id);
  }));
  app.post("/api/team/compare",teamRoute((m,req)=>{
    const {left,right}=z.object({left:z.uuid(),right:z.uuid()}).strict().parse(req.body);
    return compareReports(left,right,m.name,m.team_id);
  }));
  app.get("/api/team/relations",teamRoute((m,req)=>{
    const {field,value}=z.object({field:z.string().min(1).max(100),value:z.string().min(1).max(1000)}).parse(req.query);
    return relatedEvidence(field,value,m.team_id);
  }));
  app.post("/api/team/research",teamRoute(async(m,req,reply)=>{
    const {sourceIds,...input}=researchInput.omit({origin:true}).extend({sourceIds:z.array(z.uuid()).max(4).default([])}).strict().parse(req.body);
    const ids=[...new Set(sourceIds)];
    if (ids.length && (await privateSources(m.team_id)).filter(s=>ids.includes(s.id)).length!==ids.length) return null;
    if ((await teamBalance(m.team_id)).remaining<=0) throw new TeamBudgetError("团队本月可用 Token 不足");
    const id=randomUUID();
    const jobId=await enqueue(QUEUES.inspectSource,{...input,kind:"research",id,actor:m.name,team:{id:m.team_id,memberId:m.id,sourceIds:ids}},{singletonKey:id});
    if (!jobId) throw new Error("研究任务未入队");
    return reply.code(202).send({id,jobId});
  }));
  app.get("/api/team/jobs/:id",teamRoute(async(m,req)=>{
    const id=uuid(req);
    await ensureQueue(QUEUES.inspectSource);
    const job=await (await getBoss()).getJobById<ResearchJob>(QUEUES.inspectSource,id);
    if (!job || job.data.kind!=="research" || job.data.team?.id!==m.team_id) return null;
    const output=job.output as {message?:string}|null;
    const reason=job.state==="failed" ? (/团队本月|单次计费/.test(output?.message ?? "")?"团队预算不足或模型额度未配置":"任务失败，请检查采集配置和成员权限") : undefined;
    return {state:job.state,id:job.data.id,reason};
  }));

  app.get("/api/admin/teams",adminHandler(async()=>sql`SELECT id,name,monthly_tokens FROM teams ORDER BY name,id`));
  app.post("/api/admin/teams",adminHandler(async(req,_reply,admin)=>{
    const {name,monthly_tokens}=z.object({name:teamName,monthly_tokens:monthlyLimit}).strict().parse(req.body);
    return sql.begin(async tx=>{
      const [r]=await tx`INSERT INTO teams(id,name,monthly_tokens) VALUES(${randomUUID()},${name},${monthly_tokens}) RETURNING id,name,monthly_tokens`;
      await audit(actorOf(admin),"team.create",r.id,null,null,{name,monthly_tokens},{db:tx});
      return r;
    });
  }));
  app.patch("/api/admin/teams/:id",adminHandler(async(req,reply,admin)=>{
    const id=uuid(req),limit=z.object({monthly_tokens:monthlyLimit}).strict().parse(req.body).monthly_tokens;
    return sql.begin(async tx=>{
      const [prior]=await tx`SELECT monthly_tokens FROM teams WHERE id=${id} FOR UPDATE`;
      if (!prior) return sendProblem(req,reply,{status:404,code:"not_found",detail:"团队不存在"});
      await tx`UPDATE teams SET monthly_tokens=${limit} WHERE id=${id}`;
      await audit(actorOf(admin),"team.budget",id,null,prior.monthly_tokens,limit,{db:tx});
      return teamBalance(id,tx);
    });
  }));
  app.get("/api/admin/teams/:id/members",adminHandler(async req=>sql`SELECT id,name,username,role,revoked_at FROM team_members WHERE team_id=${uuid(req)} ORDER BY name,id`));
  app.post("/api/admin/teams/:id/members",adminHandler(async(req,reply,admin)=>{
    try {
      const member=await issueMember(uuid(req),memberInput.parse(req.body),actorOf(admin));
      return member ?? sendProblem(req,reply,{status:404,code:"not_found",detail:"团队不存在"});
    } catch (error) {
      if (error instanceof Conflict) return sendProblem(req,reply,{status:409,code:"conflict",detail:error.message});
      throw error;
    }
  }));
  app.patch("/api/admin/teams/:id/members/:member",adminHandler(async(req,reply,admin)=>{
    const {password,username}=z.object({password:memberPassword,username:memberUsername.optional()}).strict().parse(req.body);
    try {
      const member=await resetMemberPassword(uuid(req),uuid(req,"member"),password,actorOf(admin),username);
      return member ?? sendProblem(req,reply,{status:404,code:"not_found",detail:"成员不存在、已停用或缺少账号"});
    } catch(error){
      if((error as {code?:string}).code==="23505") return sendProblem(req,reply,{status:409,code:"conflict",detail:"该登录账号已存在"});
      throw error;
    }
  }));
  app.delete("/api/admin/teams/:id/members/:member",adminHandler(async(req,reply,admin)=>sql.begin(async tx=>{
    const [r]=await tx`UPDATE team_members SET revoked_at=coalesce(revoked_at,now()) WHERE team_id=${uuid(req)} AND id=${uuid(req,"member")} RETURNING id`;
    if (!r) return sendProblem(req,reply,{status:404,code:"not_found",detail:"成员不存在"});
    await tx`DELETE FROM team_sessions WHERE member_id=${r.id}`;
    await audit(actorOf(admin),"team.revoke",r.id,null,null,null,{db:tx});
    return r;
  })));
}

import { randomUUID } from "node:crypto";
import type { FastifyInstance,FastifyRequest,FastifyReply } from "fastify";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { actorOf } from "@aihot/backend/admin/auth";
import { audit,Conflict } from "@aihot/backend/audit";
import { QUEUES,enqueue,ensureQueue,getBoss } from "@aihot/backend/jobs/queue";
import { authenticateMember,issueMember,memberInput,monthlyLimit,privateSources,sourceInput,teamName,type TeamMember } from "@aihot/backend/teams/workspace";
import { teamBalance,TeamBudgetError } from "@aihot/backend/teams/budget";
import { recentReports,readReport,editInput,reviseReport,researchInput,type ResearchJob } from "@aihot/backend/research/reports";
import { copyEdition,listEditions } from "@aihot/backend/research/editions";
import { compareReports,relatedEvidence } from "@aihot/backend/research/compare";
import { reportWord } from "@aihot/backend/research/word";
import { sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";

const uuid=(req:FastifyRequest,key="id")=>z.uuid().parse((req.params as Record<string,string>)[key]);
type Handler=(m:TeamMember,req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>;
function teamRoute(fn:Handler) {
  return async (req:FastifyRequest,reply:FastifyReply)=>{
    reply.header("Cache-Control","private, no-store");
    const problem=(status:number,code:string,detail:string)=>sendProblem(req,reply,{status,code,detail});
    const member=await authenticateMember(req.headers.authorization);
    if (!member) return problem(401,"unauthorized","请使用有效的团队成员凭据");
    if (req.method!=="GET" && req.method!=="HEAD" && member.role!=="editor") return problem(403,"forbidden","需要团队编辑权限");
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

export function registerTeams(app:FastifyInstance) {
  app.get("/api/team",teamRoute(async m=>({team:m.team_name,name:m.name,role:m.role,budget:await teamBalance(m.team_id)})));
  app.get("/api/team/sources",teamRoute(m=>privateSources(m.team_id)));
  app.post("/api/team/sources",teamRoute(async(m,req)=>{
    const {name,url}=sourceInput.parse(req.body);
    const [row]=await sql`INSERT INTO team_sources(team_id,name,url) VALUES(${m.team_id},${name},${new URL(url).href})
      ON CONFLICT(team_id,url) DO UPDATE SET name=excluded.name RETURNING id,name,url`;
    return row;
  }));
  app.delete("/api/team/sources/:id",teamRoute(async(m,req)=>(await sql`DELETE FROM team_sources WHERE id=${uuid(req)} AND team_id=${m.team_id} RETURNING id`)[0]));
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
    if (ids.length && (await sql`SELECT id FROM team_sources WHERE team_id=${m.team_id} AND id IN ${sql(ids)}`).length!==ids.length) return null;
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
  app.get("/api/admin/teams/:id/members",adminHandler(async req=>sql`SELECT id,name,role,revoked_at FROM team_members WHERE team_id=${uuid(req)} ORDER BY name,id`));
  app.post("/api/admin/teams/:id/members",adminHandler(async(req,reply,admin)=>{
    const member=await issueMember(uuid(req),memberInput.parse(req.body),actorOf(admin));
    return member ?? sendProblem(req,reply,{status:404,code:"not_found",detail:"团队不存在"});
  }));
  app.delete("/api/admin/teams/:id/members/:member",adminHandler(async(req,reply,admin)=>sql.begin(async tx=>{
    const [r]=await tx`UPDATE team_members SET revoked_at=coalesce(revoked_at,now()) WHERE team_id=${uuid(req)} AND id=${uuid(req,"member")} RETURNING id`;
    if (!r) return sendProblem(req,reply,{status:404,code:"not_found",detail:"成员不存在"});
    await audit(actorOf(admin),"team.revoke",r.id,null,null,null,{db:tx});
    return r;
  })));
}

import {methodBoard,catalog,decideMethod,scanInput,decisionInput} from "@aihot/backend/research/methods";
// /api/admin/*: queries are GET, creation POST, edits PATCH, business commands POST.
// Every route goes through adminHandler (session + CSRF); manual changes are audited in the modules.
import { z } from "zod";
import { enqueue, ensureQueue, getBoss, QUEUES } from "@aihot/backend/jobs/queue";
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AdminSourceUpdate } from "@aihot/contracts/admin";
import { actorOf } from "@aihot/backend/admin/auth";
import { navCounts } from "@aihot/backend/admin/navigation";
import { Conflict,listAudit } from "@aihot/backend/audit";
import { importSelectBenchRun, listSelectBenchRuns, selectBenchRun } from "@aihot/backend/admin/selectbench";
import { modelsOverview, switchModel } from "@aihot/backend/admin/models";
import { contentChain, overrideFields, rerun, searchContent, setSeoIndexed, setVisibility } from "@aihot/backend/admin/content";
import { detachFromFact, mergeStories } from "@aihot/backend/events/corrections";
import { banFeedbackEmail, banSource, eraseFeedback, feedbackScreenshot, listFeedback, unbanSource, updateFeedback } from "@aihot/backend/admin/feedback";
import { requeueFailedArticles, runsOverview } from "@aihot/backend/admin/runs";
import { resolveDelivery } from "@aihot/backend/notify/deliver";
import { releaseReceipt } from "@aihot/backend/operations/recover";
import { replaceContactQr, setTargetEnabled, settingsOverview, updateBudget } from "@aihot/backend/admin/settings";
import { compareReports, relatedEvidence } from "@aihot/backend/research/compare";
import { listEditions, copyEdition } from "@aihot/backend/research/editions";
import { exportFeishu } from "@aihot/backend/research/delivery";
import { reportWord } from "@aihot/backend/research/word";
import {command,reviewInput as semanticReview,reviewFinding,stopRefresh} from "@aihot/backend/research/project-results";
import {sha256} from "@aihot/backend/lib/ids";
import { traces,traceInput,verifyTrace } from "@aihot/backend/research/traces";
import { readRadar } from "@aihot/backend/research/radar";
import { randomUUID } from "node:crypto";
import { readReport, recentReports, researchInput, editInput, reviseReport } from "@aihot/backend/research/reports";
import { listSourceHub, sourceHubLists } from "@aihot/backend/admin/source-hub";
import { createSource, fetchNow, listSources, previewSource, previewStoredSource, sourceDetail, updateSource } from "@aihot/backend/admin/sources";
import { sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";

// What every admin route reads its request with (the modules' admin routes too).
type Q = Record<string, string | undefined>;
export const q = (req: FastifyRequest) => req.query as Q;
export const body = <T = Record<string, unknown>>(req: FastifyRequest) => (req.body ?? {}) as T;
export const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;
const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(req, reply, { status: 404, code: "not_found", detail: "Not found." });
export const orNotFound = <T>(req: FastifyRequest, reply: FastifyReply, value: T | null) => (value === null || value === undefined ? notFound(req, reply) : value);
export const page = (req: FastifyRequest) => Math.max(1, Number(q(req).page) || 1);

function decodeImage(dataUrl: unknown): Buffer {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/s.exec(String(dataUrl ?? ""));
  if (!m) throw Object.assign(new Error("image must be a PNG, JPEG or WebP data URL"), { statusCode: 400 });
  return Buffer.from(m[2]!, "base64");
}

export function registerAdmin(app: FastifyInstance) {
  app.post("/api/sources/probe", adminHandler(async (req, reply) => {
    const { input } = z.object({ input: z.string().trim().min(1).max(2048) }).parse(req.body);
    return reply.code(202).send({ jobId: await enqueue(QUEUES.inspectSource, { kind: "probe", input }) });
  }));
  app.post("/api/sources/:id/heal", adminHandler(async (req, reply, admin) => {
    const sourceId = param(req, "id");
    return reply.code(202).send({ jobId: await enqueue(QUEUES.inspectSource, { kind: "heal", sourceId, actor: actorOf(admin) }) });
  }));
  app.get("/api/sources/jobs/:id", adminHandler(async (req, reply) => {
    const id = z.uuid().parse(param(req, "id"));
    await ensureQueue(QUEUES.inspectSource);
    const job = await (await getBoss()).getJobById(QUEUES.inspectSource, id);
    if (!job || (job.data as {team?:unknown}).team) return notFound(req, reply);
    return { state: job.state, result: job.state === "failed" ? { message: (job.output as { message?: string } | null)?.message ?? "探测失败" } : job.output };
  }));
  app.get("/api/admin/research/relations",adminHandler(async req=>{
    const {field,value}=z.object({field:z.string().min(1).max(100),value:z.string().min(1).max(1000)}).parse(req.query);
    return relatedEvidence(field,value);
  }));
  app.post("/api/admin/research/compare",adminHandler(async(req,reply,admin)=>{
    const {left,right}=z.object({left:z.uuid(),right:z.uuid()}).parse(req.body);
    return orNotFound(req,reply,await compareReports(left,right,actorOf(admin)));
  }));
  app.get("/api/admin/research/editions",adminHandler(async()=>listEditions()));
  app.post("/api/admin/research/editions",adminHandler(async(req,reply,admin)=>{
    const {kind,key}=z.object({kind:z.enum(["daily","weekly","monthly"]),key:z.string().regex(/^[0-9Ww-]{6,12}$/)}).parse(req.body);
    return orNotFound(req,reply,await copyEdition(kind,key,actorOf(admin)));
  }));
  app.get("/api/admin/research/radar", adminHandler(async () => readRadar()));
  app.get("/api/admin/research", adminHandler(async () => recentReports()));
  app.post("/api/admin/research", adminHandler(async (req, reply, admin) => {
    const input = researchInput.parse(req.body);
    const id = randomUUID();
    const jobId = await enqueue(QUEUES.inspectSource, { ...input, id, kind: "research", actor: actorOf(admin) });
    return reply.code(202).send({ jobId, id });
  }));
  app.get("/api/admin/research/:id", adminHandler(async (req, reply) =>
    orNotFound(req, reply, await readReport(z.uuid().parse(param(req, "id"))))));
  app.post("/api/admin/research/:id/feishu/:version",adminHandler(async(req,reply)=>orNotFound(req,reply,
    await exportFeishu(z.uuid().parse(param(req,"id")),z.coerce.number().int().positive().parse(param(req,"version"))))));
  app.get("/api/admin/research/:id/word/:version", adminHandler(async (req, reply) => {
    const id=z.uuid().parse(param(req,"id"));
    const version=z.coerce.number().int().positive().parse(param(req,"version"));
    const report=await readReport(id);
    const revision=report?.revisions.find(r=>r.version===version);
    if (!report || !revision) return notFound(req,reply);
    return reply.header("Content-Disposition",'attachment; filename="research-'+id+'-v'+version+'.docx"')
      .type("application/vnd.openxmlformats-officedocument.wordprocessingml.document").send(reportWord(revision.body,report.evidence,version));
  }));
  app.post("/api/admin/research/:id/revisions", adminHandler(async (req, reply, admin) =>
    orNotFound(req, reply, await reviseReport(z.uuid().parse(param(req,"id")), editInput.parse(req.body), actorOf(admin)))));
  // Sources
  app.get("/api/admin/sources", adminHandler(async (req) => {
    const f = q(req);
    return listSources({ q: f.q, kind: f.kind, health: f.health, mode: f.mode, use: f.use, enabled: f.enabled as "true" | "false" | undefined, page: page(req) });
  }));
  app.post("/api/admin/sources", adminHandler(async (req, _reply, admin) => createSource(body(req), actorOf(admin))));
  app.post("/api/admin/sources/preview", adminHandler(async (req) => previewSource(body(req) as never)));
  app.get("/api/admin/sources/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await sourceDetail(param(req, "id")))));
  app.patch("/api/admin/sources/:id", adminHandler(async (req, reply, admin) => {
    const b = body<AdminSourceUpdate>(req);
    return orNotFound(req, reply, await updateSource(param(req, "id"), b, actorOf(admin)));
  }));
  app.post("/api/admin/sources/:id/preview", adminHandler(async (req, reply) => orNotFound(req, reply, await previewStoredSource(param(req, "id")))));
  app.post("/api/admin/sources/:id/fetch", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await fetchNow(param(req, "id"), actorOf(admin)))));

  app.get("/api/admin/source-hub/methods",adminHandler(async()=>{
    const profiles=await catalog();
    return {profiles:profiles.size,rows:await methodBoard(profiles)};
  }));
  app.post("/api/admin/source-hub/methods",adminHandler(async(req,reply)=>{
    const {query}=scanInput.parse(body(req));
    if(process.env.COLLECT_ENABLED!=="true")throw new Conflict("未启用采集。");
    const jobId=await enqueue(QUEUES.inspectSource,{kind:"methods",query},{singletonKey:"methods:"+sha256(query)});
    if(!jobId)throw new Conflict("已有任务等待处理。");
    reply.code(202);
    return {jobId};
  }));
  app.post("/api/admin/source-hub/methods/review",adminHandler((req,_reply,admin)=>
    decideMethod(decisionInput.parse(body(req)),actorOf(admin))));
  app.post("/api/admin/source-hub/projects",adminHandler(async(req,reply,admin)=>{
    const {origin,repo,auto}=command.parse(body(req));
    if(process.env.COLLECT_ENABLED!=="true")throw new Conflict("未启用采集。");
    const jobId=await enqueue(QUEUES.inspectSource,{kind:"project",actor:actorOf(admin),origin,repo,auto},
      {singletonKey:sha256(origin+repo)});
    if(!jobId)throw new Conflict("已有研判任务等待处理。");
    reply.code(202);
    return {jobId};
  }));
  app.post("/api/admin/source-hub/projects/review",adminHandler((req,_reply,admin)=>
    reviewFinding(semanticReview.parse(body(req)),actorOf(admin))));
  app.post("/api/admin/source-hub/projects/stop",adminHandler((req,_reply,admin)=>
    stopRefresh(command.parse(body(req)),actorOf(admin))));
  app.get("/api/admin/source-hub/traces",adminHandler(async req=>{
    const {page}=z.object({page:z.coerce.number().int().positive().max(100000).default(1)}).parse(req.query);
    return traces({page});
  }));
  app.post("/api/admin/source-hub/traces",adminHandler((req,_reply,admin)=>{
    if(process.env.COLLECT_ENABLED!=="true")throw new Conflict("管理员尚未启用采集");
    return verifyTrace(traceInput.parse(body(req)),actorOf(admin));
  }));
  for (const list of sourceHubLists) {
    app.get(`/api/admin/source-hub/${list}`, adminHandler(async (req) => listSourceHub(list, req.query)));
  }

  // Content and events
  app.get("/api/admin/content", adminHandler(async (req) => ({ rows: await searchContent(q(req).q ?? "") })));
  app.get("/api/admin/content/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await contentChain(param(req, "id")))));
  app.post("/api/admin/content/:id/visibility", adminHandler(async (req, _reply, admin) => setVisibility(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/seo", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await setSeoIndexed(param(req, "id"), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/content/:id/override", adminHandler(async (req, _reply, admin) => overrideFields(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/rerun", adminHandler(async (req, reply, admin) => {
    const b = body<import("@aihot/contracts/admin").AdminRerun>(req);
    const requestId = String(req.headers["idempotency-key"] ?? "");
    return orNotFound(req, reply, await rerun(param(req, "id"), b.step, requestId, actorOf(admin), { preview: b.preview, version: b.version }));
  }));
  app.post("/api/admin/content/:id/detach", adminHandler(async (req, _reply, admin) => detachFromFact(param(req, "id"), String(body(req).reason ?? ""), actorOf(admin))));
  app.post("/api/admin/stories/merge", adminHandler(async (req, _reply, admin) => {
    const b = body<{ from: number; into: number; reason: string }>(req);
    return mergeStories(Number(b.from), Number(b.into), b.reason, actorOf(admin));
  }));

  // Feedback
  app.get("/api/admin/feedback", adminHandler(async (req) => {
    const f = q(req);
    return listFeedback({ status: f.status, kind: f.kind, idea: f.idea, q: f.q, page: page(req) });
  }));
  app.patch("/api/admin/feedback/:id", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await updateFeedback(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/feedback/:id/erase", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await eraseFeedback(Number(param(req, "id")), String(body(req).reason ?? ""), actorOf(admin)))));
  app.get("/api/admin/feedback/:id/screenshot", adminHandler(async (req, reply) => {
    const file = await feedbackScreenshot(Number(param(req, "id")));
    const data = file ? await readFile(file).catch(() => null) : null;
    if (!data) return notFound(req, reply);
    const ext = file!.split(".").pop();
    return reply.type(ext === "jpeg" || ext === "jpg" ? "image/jpeg" : `image/${ext}`).send(data);
  }));
  app.post("/api/admin/feedback-bans", adminHandler(async (req, reply, admin) => {
    const b = body<{ sourceHash: string; feedbackId?: number; reason: string }>(req);
    if (b.feedbackId !== undefined) await banFeedbackEmail(b.feedbackId, b.reason, actorOf(admin));
    else await banSource(b.sourceHash, b.reason, actorOf(admin));
    return reply.code(204).send();
  }));
  app.delete("/api/admin/feedback-bans/:hash", adminHandler(async (req, reply, admin) => {
    await unbanSource(param(req, "hash"), actorOf(admin));
    return reply.code(204).send();
  }));

  // Runs
  app.get("/api/admin/runs", adminHandler(async () => runsOverview()));
  app.post("/api/admin/receipts/:id/release", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await releaseReceipt(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/deliveries/:id/resolve", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await resolveDelivery(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/processing/requeue", adminHandler(async (req, _reply, admin) => requeueFailedArticles(body(req) as never, actorOf(admin))));

  // Settings
  app.get("/api/admin/settings", adminHandler(async () => settingsOverview()));
  app.post("/api/admin/settings/contact-qr", adminHandler(async (req, _reply, admin) => {
    const b = body<{ slot: "wechatQr" | "feishuQr"; image: string }>(req);
    return replaceContactQr({ slot: b.slot, data: decodeImage(b.image) }, actorOf(admin));
  }));
  app.post("/api/admin/notify-targets/:key", adminHandler(async (req, reply, admin) => {
    const b = body<{ enabled: boolean; reason: string }>(req);
    return orNotFound(req, reply, await setTargetEnabled(param(req, "key"), !!b.enabled, b.reason, actorOf(admin)));
  }));
  app.put("/api/admin/budgets/:service", adminHandler(async (req, _reply, admin) => updateBudget(param(req, "service"), body(req) as never, actorOf(admin))));


  // Models and evaluation
  app.get("/api/admin/models", adminHandler(async (req) => modelsOverview(Math.min(90, Number(q(req).days) || 7))));
  app.post("/api/admin/models/:capability", adminHandler(async (req, _reply, admin) => {
    const b = body<{ model: string | null; reason: string }>(req);
    return switchModel(param(req, "capability"), b.model ?? null, String(b.reason ?? ""), actorOf(admin));
  }));

  // SelectBench
  app.get("/api/admin/selectbench", adminHandler(async () => ({ runs: await listSelectBenchRuns() })));
  app.get("/api/admin/selectbench/:id", adminHandler(async (req, reply) => {
    const f = q(req);
    return orNotFound(req, reply, await selectBenchRun(param(req, "id"), { model: f.model, outcome: f.outcome, stratum: f.stratum, disagree: f.disagree === "1" }));
  }));
  app.post("/api/admin/selectbench/import", adminHandler(async (req, _reply, admin) => {
    const b = body<{ label: string; report: unknown }>(req);
    return importSelectBenchRun(b.report, String(b.label || "导入的对比运行"), actorOf(admin));
  }));

  // Attention counts for the navigation, and the audit trail.
  app.get("/api/admin/nav-counts", adminHandler(async () => navCounts()));
  app.get("/api/admin/audit", adminHandler(async (req) => listAudit({ subject: q(req).subject, action: q(req).action, page: page(req) })));
}

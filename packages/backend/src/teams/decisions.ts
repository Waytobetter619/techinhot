import {randomUUID} from "node:crypto";
import {z} from "zod";
import {sql} from "../db.ts";
import {audit,Conflict} from "../audit.ts";
import {sha256} from "../lib/ids.ts";
import {publicKnowledge} from "../publication/knowledge.ts";
import {identityKeyForUrl} from "../lib/url.ts";
import {catalog} from "../research/methods.ts";
import type {TeamMember} from "./workspace.ts";
import {industryVersion} from "./industry.ts";
import lab from "../../../../industry/evidence/rco.json" with {type:"json"};

const day=86400000;
type Doc={article_id:string;digest:string;title:string;summary:string;url:string;source:string;available:Date;
  published:Date;first_party:boolean;entities:string[];events:string[]};
const stages=[
  ["取消或否认",/终止合同|撤销订单|取消(?:了)?(?:采购|合同|订单)|合同解除|denied the deal|cancelled (?:the )?(?:order|contract)/i],
  ["续约",/续签|续约|renewed (?:its |the )?contract/i],
  ["回款",/收到.{0,15}(?:货款|合同款|付款)|已回款|完成付款|payment received|invoice paid/i],
  ["交付",/完成交付|正式交付|完成验收|通过验收|delivered to/i],
  ["签约",/签订.{0,16}(?:合同|采购协议)|签署.{0,16}(?:合同|采购协议)|签约|signed (?:a |the )?contract/i],
  ["中标",/中标|成交公告|won (?:a |the )?contract/i],
  ["订单",/获.{0,12}订单|订单金额|采购订单|purchase order/i],
  ["收入披露",/营收|年化(?:经常性)?收入|销售收入|季度收入|回款金额|\bARR\b|reported revenue/i],
  ["试点",/试点|试用合同|pilot deployment/i],
  ["招标",/招标公告|公开招标|采购公告|招标采购|招标项目|call for tenders/i],
  ["采购或洽谈",/合同|采购|询价|付款|付费客户|意向订单|订单|出售.{0,18}访问权|tender|procurement/i],
] as const;
export function commercial(text:string){
  for(const [stage,pattern] of stages){
    if(!pattern.test(text))continue;
    const negative=/否认|并未|尚未|未签|未中标|未续签|未能签署|未支付|尚无|未达标|并无|未通过|没有|不再|未正式|未能|未达成|未完成|未实现|无意|未获|未付款|未回款|未收到|未交付|未续约|取消|中止|终止|延期|暂停|not yet|denied|cancelled/i.test(text);
    const intent=/拟|有望|预计|预期|计划|目标|前景|洽谈|意向|将于|将签|将完成|将采购|将交付|将支付|将收到|将获|预计交付|承诺|候选人|或将|可能|据称|考虑|预计|projected|propos|plan[s ]|forecast/i.test(text);
    const realized=/突破|超过|达到|已完成|已签|已获|已回款/.test(text);
    const status=negative||stage==="取消或否认"?"否认或变更":intent&&!(stage==="收入披露"&&realized&&/提前.*目标/.test(text))?"意向或预期":
      /据报道|传闻|知情人士|消息人士|据悉|据传|据报|reportedly/i.test(text)?"待核实":"来源陈述";
    const amounts=[...new Set(text.match(/(?:人民币|美元|港币|US\$|\$)?\s*\d[\d,.]*(?:\.\d+)?\s*(?:万亿|亿|万|千)?(?:美元|人民币|港元|欧元|元|英镑)|(?:US\$|\$)\s*\d+(?:\.\d+)?\s*(?:million|billion|[bm])?/gi)??[])];
    return {stage,status,amounts};
  }
  return null;
}
async function corpus(){
  return sql<Doc[]>`SELECT v.*,p.first_party,
    greatest(v.published,p.discovered_at,CASE WHEN p.selected THEN p.visible_after END,
      CASE WHEN p.revision>1 THEN p.updated_at END) AS available,
    ARRAY(SELECT DISTINCT i.name FROM industry_entities i WHERE i.record_key=d.record_key
      AND i.kind IN ('企业','机构','产品') ORDER BY i.name) AS entities,
    ARRAY(SELECT DISTINCT e.category FROM industry_events e WHERE e.record_key=d.record_key) AS events
    FROM (${publicKnowledge()}) v JOIN publications p USING(article_id)
    LEFT JOIN industry_documents d ON d.article_id=p.article_id AND d.digest=v.digest
      AND d.revision=p.revision AND d.extractor=${industryVersion}
    WHERE v.published<=now() ORDER BY v.published DESC,v.article_id`;
}
function matching(d:Doc,q:string){
  return !q||[d.title,d.summary,...d.entities].some(t=>t.toLowerCase().includes(q.toLowerCase()));
}
function deal(d:Doc){
  if(!URL.canParse(d.url)||!/^https?:/i.test(d.url))return null;
  const sentences=[d.title,...d.summary.split(/[。！？\n]/)].map(s=>s.trim()).filter(Boolean);
  for(const quote of sentences){
    const claim=commercial(quote);
    if(!claim)continue;
    const fingerprint=sha256(JSON.stringify([d.article_id,d.digest,quote]));
    return {...claim,fingerprint,quote,title:d.title,url:d.url,at:d.published.toISOString(),source:d.source,
      parties:d.entities.filter(e=>quote.toLowerCase().includes(e.toLowerCase())),domain:new URL(d.url).hostname,
      provenance:d.first_party?"第一方发布":"媒体或转载",expired:Date.now()-d.published.getTime()>180*day};
  }
  return null;
}
export const reviewDeal=z.object({fingerprint:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(["confirmed","excluded","pending"]),
  buyer:z.string().trim().max(120).default(""),seller:z.string().trim().max(120).default(""),
  reference:z.string().trim().max(180).default(""),version:z.string().max(32).default("")}).strict();

export async function reviewCommercial(m:TeamMember,input:z.infer<typeof reviewDeal>){
  const {fingerprint,decision,buyer,seller,reference,version}=input;
  const item=(await corpus()).map(deal).find(d=>d?.fingerprint===fingerprint);
  if(!item)throw new Conflict("来源已修订或撤回");
  if(decision==="confirmed"&&(!reference||(!buyer&&!seller)))throw new Conflict("请填写核对凭据及至少一个主体");
  return sql.begin(async tx=>{
    const result=await tx`INSERT INTO deal_reviews(team_id,member_id,fingerprint,decision,buyer,seller,reference)
      VALUES(${m.team_id},${m.id},${fingerprint},${decision},${buyer},${seller},${reference})
      ON CONFLICT(team_id,fingerprint) DO UPDATE SET member_id=excluded.member_id,decision=excluded.decision,
        buyer=excluded.buyer,seller=excluded.seller,reference=excluded.reference,updated_at=now()
      WHERE date_trunc('milliseconds',deal_reviews.updated_at)=${version&&z.iso.datetime().safeParse(version).success?new Date(version):null}
      RETURNING fingerprint`;
    if(!result.length)throw new Conflict("复核状态已变化，请刷新");
    await audit("member:"+m.id,"team.deal-review",fingerprint,null,null,{team:m.team_id,decision},{db:tx});
    return {ok:true};
  });
}
const topics=z.enum(["商业动态","技术研发","产品发布","全部报道"]);
type Kind=z.infer<typeof topics>;
export const decisionQuery=z.object({q:z.string().trim().max(90).default(""),kind:topics.default("商业动态"),
  days:z.coerce.number().int().refine(n=>[1,3,7,30].includes(n)).default(1),offset:z.coerce.number().int().min(0).max(50000).default(0)});
type Filter=z.infer<typeof decisionQuery>;
function qualifies(d:Doc,kind:Kind){
  return kind==="全部报道"|| (kind==="商业动态"?!!deal(d):d.events.includes(kind));
}

// Estimate the observable event "at least one matching report in H days".
// Rolling windows only use material already visible by their own cutoff.
export function forecast(days:number,available:number[],start:number,end:number){
  const signals=[...new Set(available.filter(t=>t>=start&&t<end).map(t=>Math.floor(t/day)))].sort((a,b)=>a-b);
  const first=Math.ceil(start/day),today=Math.floor(end/day);
  const has=(from:number,until:number)=>signals.some(t=>t>=from&&t<until);
  function estimate(at:number){
    const samples=[];
    for(let d=at-days;d>=first&&samples.length<52;d-=days)samples.push(+has(d,d+days));
    const n=samples.length;
    if(n<3)return {probability:null,baseline:null,n};
    const baseline=(1+samples.reduce((s,v)=>s+v,0))/(2+n);
    const recent=samples.slice(0,4);
    const rate=(recent.reduce((s,v)=>s+v,0)+4*baseline)/(recent.length+4);
    return {probability:rate,baseline,n};
  }
  const tests=[];
  for(let t=today-days;t>=first+3*days&&tests.length<32;t-=days){
    const f=estimate(t);
    if(f.probability===null)continue;
    const actual=+has(t,t+days);
    tests.push({at:new Date(t*day).toISOString(),actual,probability:f.probability,
      loss:(f.probability-actual)**2,baselineLoss:(f.baseline!-actual)**2});
  }
  const score=tests.length?tests.reduce((s,t)=>s+t.loss,0)/tests.length:null;
  const baselineScore=tests.length?tests.reduce((s,t)=>s+t.baselineLoss,0)/tests.length:null;
  return {...estimate(today),score,baselineScore,tests,signalDays:signals.filter(t=>t>=first&&t<today).length};
}
export const scenario=z.object({build:z.number().nonnegative().max(1e10),buy:z.number().nonnegative().max(1e10),
  partner:z.number().nonnegative().max(1e10),wait:z.number().nonnegative().max(1e10),
  benefit:z.number().nonnegative().max(1e10),months:z.number().int().positive().max(120)}).strict();
export const caseInput=decisionQuery.pick({q:true,kind:true,days:true}).extend({
  rival:z.object({explanation:z.string().trim().min(2).max(500),probability:z.number().min(0).max(1)}).strict().optional(),
  assumptions:scenario,note:z.string().trim().min(2).max(500),choice:z.enum(["自研","采购","合作","暂缓"])}).strict();
export const closeInput=z.object({actual:z.number().min(-1e12).max(1e12),note:z.string().trim().min(2).max(500)}).strict();
function model(docs:Doc[],filter:Pick<Filter,"q"|"kind"|"days">,now:Date){
  const valid=docs.filter(d=>+d.available<=+now);
  const relevant=valid.filter(d=>matching(d,filter.q)&&qualifies(d,filter.kind));
  const start=valid.reduce((s,d)=>Math.min(s,+d.available),+now);
  const estimated=forecast(filter.days,relevant.map(d=>+d.available),start,+now);
  const useRecent=estimated.tests.length>=12&&estimated.score!==null&&estimated.baselineScore!==null&&estimated.score<estimated.baselineScore;
  return {...estimated,useRecent,probability:estimated.signalDays?(useRecent?estimated.probability:estimated.baseline):null,start:new Date(start).toISOString(),evidence:relevant.slice(0,8).map(d=>({
    title:d.title,url:d.url,at:d.available.toISOString(),digest:d.digest})),observed:relevant.length};
}
export async function freezeDecision(m:TeamMember,input:z.infer<typeof caseInput>,now=new Date()){
  const f=model(await corpus(),input,now);
  if(f.probability===null||!f.signalDays)throw new Conflict("匹配历史不足，请缩短观察窗口或调整主题。");
  const id=randomUUID(),due=new Date(+now+input.days*day);
  const estimate={version:1,rival:input.rival??null,useRecent:f.useRecent,probability:f.probability,baseline:f.baseline,n:f.n,days:input.days,
    evidence:f.evidence.map(d=>d.digest),choice:input.choice};
  await sql`INSERT INTO decision_cases(id,team_id,member_id,subject,kind,note,estimate,assumptions,created_at,due_at)
    VALUES(${id},${m.team_id},${m.id},${input.q},${input.kind},${input.note},${sql.json(estimate)},${sql.json(input.assumptions)},${now},${due})`;
  return {id};
}
export async function closeDecision(m:TeamMember,id:string,input:z.infer<typeof closeInput>,now=new Date()){
  const [item]=await sql`SELECT * FROM decision_cases WHERE id=${id} AND team_id=${m.team_id} AND closed_at IS NULL`;
  if(!item)return null;
  if(+item.due_at>+now)throw new Conflict("观察期未结束");
  const relevant=(await corpus()).filter(d=>matching(d,item.subject)&&qualifies(d,item.kind)&&
    +d.available>=+item.created_at&&+d.available<+item.due_at);
  const event=Number(!!relevant.length);
  const saved=await sql`UPDATE decision_cases SET closed_at=${now},outcome=${sql.json({...input,event,
    loss:(item.estimate.probability-event)**2,
    rivalLoss:item.estimate.rival?(item.estimate.rival.probability-event)**2:null,evidence:relevant.map(d=>d.digest)})}
    WHERE team_id=${m.team_id} AND id=${id} AND closed_at IS NULL RETURNING id`;
  return saved.length?{id}:null;
}


export function labSummary(){
  const tests=lab.trials;
  const maximum=(field:"normal"|"tangent"|"residual")=>Math.max(...tests.map(t=>t[field]));
  const pass=tests.length===10&&new Set(tests.map(t=>t.groups+"/"+t.seed)).size===10&&tests.every(t=>
    t.normal>=0&&t.normal<1e-9&&t.tangent>=0&&t.tangent<1e-8&&t.residual>=0&&t.residual<1e-6&&t.before>1e-6);
  return {...lab,passed:pass,maximum:{normal:maximum("normal"),tangent:maximum("tangent"),residual:maximum("residual")}};
}

export async function decisions(m:TeamMember,f:Filter){
  const [docs,reviews,cases,profiles]=await Promise.all([corpus(),
    sql`SELECT * FROM deal_reviews WHERE team_id=${m.team_id}`,
    sql`SELECT id,subject,kind,note,estimate,assumptions,created_at,due_at,closed_at,outcome
      FROM decision_cases WHERE team_id=${m.team_id} ORDER BY created_at DESC LIMIT 60`,catalog(true)]);
  const lookup=new Map(reviews.map(r=>[r.fingerprint,r]));
  const distinct=new Set<string>(),titles=new Set<string>();
  const allItems=docs.flatMap(d=>{
    const item=deal(d);
    if(!item)return [];
    const r=lookup.get(item.fingerprint);
    const url=identityKeyForUrl(item.url)??item.url;
    const title=item.title.replace(/[\s\p{P}]/gu,"").toLowerCase();
    if(distinct.has(url)||titles.has(title))return [];
    distinct.add(url);titles.add(title);
    return [{...item,decision:r?.decision??"pending",buyer:r?.buyer??"",seller:r?.seller??"",
      reference:r?.reference??"",version:r?.updated_at.toISOString()??""}];
  });
  // A reviewed contract number groups stages; a cancellation overrides an
  // earlier award. Unreviewed links and company ARR never become payments.
  const orders=new Map<string,typeof items[number]>();
  for(const item of allItems){
    if(item.decision!=="confirmed"||!item.reference||!item.buyer||!item.seller||item.expired||
      item.status==="意向或预期"||item.stage==="收入披露")continue;
    const key=JSON.stringify([item.buyer,item.seller,item.reference]);
    if(!orders.has(key))orders.set(key,item);
  }
  const items=allItems.filter(i=>!f.q||[i.title,i.quote,i.buyer,i.seller,i.reference,...i.parties].some(v=>v.toLowerCase().includes(f.q.toLowerCase())));
  const result=model(docs,f,new Date());
  return {forecast:result,items:items.slice(f.offset,f.offset+25),total:items.length,cases,
    orders:[...orders.values()].filter(r=>!f.q||items.some(i=>r.buyer===i.buyer&&r.seller===i.seller&&r.reference===i.reference)).map(r=>({buyer:r.buyer,seller:r.seller,ref:r.reference,
      at:r.at,stage:r.status==="否认或变更"?"取消或待复核":r.stage,url:r.url})),
    projects:[...profiles.values()].map(p=>({paper:p.paper,repo:p.repo,title:p.title,sha:p.sha,
      proof:p.cited?"论文作者链接":p.sha?"跨渠道核验":"论文提及"})),
    experiment:[...profiles.values()].some(p=>p.repo===lab.repo&&p.sha===lab.commit)?labSummary():null};
}

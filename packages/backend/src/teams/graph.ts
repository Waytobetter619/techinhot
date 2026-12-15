import { createHash } from "node:crypto";
import { ENTITIES, TOPIC_TAGS, ENTITY_TAGS } from "@aihot/industry/taxonomy";
import { identityKeyForUrl } from "../lib/url.ts";
import type { PublicItem } from "../publication/knowledge.ts";

const risks=/尚未|否认|澄清|更正|撤销|推迟|延期|终止|取消|未达|辟谣|denied|retract|correction|cancelled/i;
const plans=/计划|预计|拟|有望|可能|意向|或将|预期|计划中|planned|expected|proposed/i;
const actions=[
  ["监管","监管|立法|管制|法案|禁令|regulat","查阅监管原文、适用范围和生效日期"],
  ["交付","量产|投产|交付|出货|shipment","核查交付数量、验收及财务记录"],
  ["交易","中标|签约|订单|采购|收购|融资|合同|acqui[rs]|funding","比对双方公告与成交条件"],
  ["研发","论文|研究|专利|实测|开源|arxiv|github|research","核对原始论文、代码与独立复现"],
  ["发布","发布|推出|上线|launch|release","核查正式版本与可用范围"]
] as const;

function subjects(item:PublicItem) {
  const nodes=new Map<string,string>();
  for(const tag of item.tags) {
    const id=tag.startsWith("entity:")?tag.slice(7):"";
    const company=id && Object.hasOwn(ENTITIES,id)?ENTITIES[id]?.name:undefined;
    if(company) nodes.set(company,"主体");
    else if(ENTITY_TAGS.some(t=>t===tag)) nodes.set(tag,"主体");
    else if(TOPIC_TAGS.some(t=>t===tag)) nodes.set(tag,"产业主题");
  }
  return nodes;
}

function evidence(d:PublicItem,subject:string) {
  const sentences=[d.title,...d.summary.split(/[。！？；\n]/)].map(t=>t.trim()).filter(Boolean);
  const matches=sentences.filter(t=>t.toLowerCase().includes(subject.toLowerCase()));
  const focus=matches.length?matches:sentences;
  const quote=focus.find(t=>risks.test(t))??focus.find(t=>actions.some(a=>new RegExp(a[1],"i").test(t)))??focus[0]!;
  const action=actions.find(a=>new RegExp(a[1],"i").test(quote));
  const qualifier=sentences.some(t=>risks.test(t))?"需复核":sentences.some(t=>plans.test(t))?"计划或预期":"来源陈述";
  return {id:d.article_id,digest:d.digest,url:d.url,title:d.title,source:d.source,sourceId:d.source_id,
    domain:new URL(d.url).hostname.replace(/^www\./,""),published:d.published,channel:d.channel,quote,
    qualifier,relation:matches.length?"提及":"标注",action:action?.[0]??"动态",
    gap:action?.[2]??"查找当事方原始材料和另一家独立来源",related:[...subjects(d).keys()].filter(n=>n!==subject)};
}

export function buildGraph(rows:PublicItem[]) {
  const groups=new Map<string,{kind:string;docs:ReturnType<typeof evidence>[]}>();
  const urls=new Set<string>(), titles=new Set<string>();
  for(const d of rows) {
    const key=identityKeyForUrl(d.url);
    const title=d.title.toLowerCase().replace(/[\p{P}\s]/gu,"");
    if(!key || !title || urls.has(key) || titles.has(title))continue;
    urls.add(key);titles.add(title);
    for(const [name,kind] of subjects(d)) {
      if(!groups.has(name))groups.set(name,{kind,docs:[]});
      groups.get(name)!.docs.push(evidence(d,name));
    }
  }
  return [...groups].flatMap(([name,{kind,docs}])=>{
    if(docs.length<2)return [];
    const domains=new Set(docs.map(d=>d.domain)).size;
    const sources=new Set(docs.map(d=>d.sourceId)).size;
    const channels=[...new Set(docs.map(d=>d.channel))];
    const priority=docs.find(d=>d.qualifier==="需复核")??docs[0]!;
    const caution=priority.qualifier==="需复核";
    const level=caution?"优先复核":domains<2||sources<2?"单源跟踪":"多源线索";
    const events=[...new Set(docs.map(d=>d.action))].join("、");
    const finding=`${name} 相关的 ${docs.length} 篇资料涉及${events}，覆盖 ${domains} 个域名。`+
      (caution?"存在更正、延期或否定表述。":docs.some(d=>d.qualifier==="计划或预期")?"含预期信息，落地情况待核实。":
        level==="单源跟踪"?"缺少另一来源的交叉验证。":"多处报道关注同一主题，仍需排除转载。");
    const next=caution?"核查更正与否认内容，重新对照早期报道。":priority.gap+"。";
    const version=createHash("sha256").update(JSON.stringify([name,docs.map(d=>[d.id,d.digest]),finding,next])).digest("hex");
    const links=new Map<string,number>();
    for(const d of docs)for(const other of d.related)links.set(other,(links.get(other)??0)+1);
    return [{name,kind,level,version,finding,next,domains,sources,channels,
      links:[...links].map(([target,count])=>({target,count})).sort((a,b)=>b.count-a.count),docs}];
  }).sort((a,b)=>Number(b.level==="优先复核")-Number(a.level==="优先复核")||b.domains-a.domains||b.docs.length-a.docs.length);
}

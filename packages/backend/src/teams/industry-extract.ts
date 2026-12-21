import { organizationNames,names,topics,eventRules } from "@aihot/industry/intelligence";
import { sha256 } from "../lib/ids.ts";

type Field="title"|"summary";
type Span={field:Field;start:number;end:number;text:string};
type Entity={key:string;kind:string;name:string;aliases:string[];mentions:Span[]};
const normalize=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim();
const lexicon=new Map<string,{key:string;kind:string;name:string}>();
function register(alias:string,kind:string,name:string,id=normalize(name)){
  if(!lexicon.has(normalize(alias)))lexicon.set(normalize(alias),{kind,name,key:kind+":"+id});
}
for(const {alias,name,id} of organizationNames)register(alias,"企业",name,id);
for(const [kind,groups] of Object.entries(names))for(const group of groups)
  for(const alias of group)register(alias,kind,group[0]!);
for(const t of topics)register(t,"技术",t);

function escapeWord(word:string) {
  const body=word.replace(/[.*+?^${}()|[\]\\]/g,"\\$&").replace(/ +/g,"\\s+");
  return (/^[a-z0-9]/.test(word)?"(?<![a-z0-9_])":"")+body+(/[a-z0-9]$/.test(word)?"(?![a-z0-9_])":"");
}
const dictionary=new RegExp([...lexicon.keys()].sort((a,b)=>b.length-a.length).map(escapeWord).join("|"),"gi");
const inferred:[string,RegExp][]=[
  ["企业",/(?:^|[\s，。；：、]|由|与|向|和|对)([\u4e00-\u9fa5]{2,15}(?:股份有限公司|有限责任公司|有限公司))/gu],
  ["企业",/(?:初创公司|创业公司|初创企业|初创|公司)\s*([A-Z][a-zA-Z0-9-]{2,}(?: [A-Z][a-zA-Z-]+)?)/g],
  ["企业",/\b([A-Z][\w-]{2,}(?: [A-Z][\w-]+)?)\s*(?=宣布完成|获得\s*\d+|融资\s*\d+|领投|完成收购|raises? \$)/g],
  ["机构",/(?:^|[\s，。；：、]|来自|与|由)([\u4e00-\u9fa5]{2,10}(?:大学|研究院|科学院))/gu],
  ["人物",/(?:首席执行官|董事长|创始人|总裁|CEO|CTO|高管)\s*([A-Z][a-z]+(?: [A-Z][a-z]+){1,2}|[\u4e00-\u9fa5]{2,4}(?=在|表示|指出|称|宣布|认为|，))/g],
  ["产品",/\b((?:GPT|Gemini|Claude(?: (?:Opus|Sonnet|Haiku))?|Lyria|Muse Spark|Kling|Nemotron|Nano Banana|Llama|Datasette|Qwen|Mistral Large|iPhone)[- ]?\d+(?:\.\d+)*(?:[a-z]\d+)?(?: (?:Pro|Preview|Astra|Decision))?)\b/gi],
  ["产品",/(?:发布|推出|上线)\s*([A-Z][A-Za-z0-9-]{2,}(?: [A-Z][A-Za-z0-9-]{2,})?)(?=\s|[，。]|$)/g]
];

function resolve(title:string,summary:string){
  const entities=new Map<string,Entity>();
  for(const field of ["title","summary"] as const){
    const value=field==="title"?title:summary;
    const found:{start:number;text:string;kind:string}[]=[];
    for(const m of value.matchAll(dictionary))found.push({start:m.index,text:m[0],kind:lexicon.get(normalize(m[0]))!.kind});
    for(const [kind,pattern] of inferred)for(const m of value.matchAll(pattern)){
      const text=m[1]!;
      if(/^(?:CEO|CTO|The|IPO|Series|人工智能|其|投资|该公司|研究人员|会面|离职|辞职|发表|宣布|公司|出席|任命)$/i.test(text))continue;
      if(kind==="机构"&&/如何|帮助|助力|与|由|来自|合作|的|一所|进入/.test(text))continue;
      found.push({start:m.index+m[0].lastIndexOf(text),text,kind});
    }
    let end=0;
    for(const hit of found.sort((a,b)=>a.start-b.start||b.text.length-a.text.length)){
      const {start,text,kind}=hit;
      if(start<end)continue;
      const canonical=lexicon.get(normalize(text))??{key:kind+":"+normalize(text),kind,name:text};
      end=start+text.length;
      const entity=entities.get(canonical.key)??{...canonical,aliases:[],mentions:[]} as Entity;
      if(!entity.aliases.includes(text))entity.aliases.push(text);
      entity.mentions.push({field,start,end,text});
      entities.set(entity.key,entity);
    }
  }
  return [...entities.values()];
}

const scales:Record<string,number>={"万亿":1e12,"亿":1e8,"万":1e4,billion:1e9,million:1e6,bn:1e9,m:1e6};
function money(quote:string,category:string){
  if(!["投融资","投资扩产","招投标","商业合作"].includes(category))return null;
  const matches=[];
  for(const m of quote.matchAll(/(?:人民币|美元|港币|欧元|US\$|[$€])?\s*\d[\d,]*(?:\.\d+)?\s*(?:万亿|亿|万|billion|million|bn\b|m\b)?\s*(?:美元|欧元|港元|人民币|元)?/gi)){
    const raw=m[0].trim(),unit=raw.match(/美元|欧元|港元|港币|人民币|元|[$€]/)?.[0];
    if(!unit)continue;
    const before=quote.slice(0,m.index).trim().slice(-12),after=quote.slice(m.index+m[0].length).trim();
    if(/估值|市值|营收|收入|利润|亏损|股价|valuation|valued/i.test(before)||/^(?:估值|市值|营收|收入|利润|亏损|股价|valuation)/i.test(after))continue;
    if(/(?:至|到|[-~～])$/.test(before)||/^(?:至|到|[-~～])/.test(after))continue;
    const quantity=Number(raw.match(/\d[\d,]*(?:\.\d+)?/)![0].replaceAll(",",""));
    const scale=raw.match(/万亿|亿|万|billion|million|bn\b|m\b/i)?.[0].toLowerCase()??"";
    const value=quantity*(scales[scale]??1);
    if(!Number.isFinite(value)||value>Number.MAX_SAFE_INTEGER)continue;
    const currency=/美元|\$/.test(unit)?"USD":/欧元|€/.test(unit)?"EUR":/港/.test(unit)?"HKD":"CNY";
    matches.push({raw,value,currency,modifier:before.match(/(?:约|逾|近|超过|超|不低于|至少|至多|不足)$/)?.[0]??null});
  }
  return matches.length===1?matches[0]!:null;
}

function capacity(quote:string){
  const all=[...quote.matchAll(/(?:规划产能|年产能?|设计产能|产能|年出货量|出货量)\s*(?:(?:19|20)\d{2}\s*年\s*)?(?:达|为|达到|约|超过|新增|将达|提升至|扩大至)?\s*(\d+(?:\.\d+)?)\s*(万|亿)?\s*(GWh|MWh|kWh|GW|MW|吨|辆|台|片|套|件)(?:\/年)?/gi)];
  if(all.length!==1)return null;
  const m=all[0]!,value=Number(m[1])*(scales[m[2]??""]??1);
  if(!Number.isFinite(value)||value>Number.MAX_SAFE_INTEGER)return null;
  return {raw:m[0],value,unit:m[3]!+(/年产|年出货|\/年/.test(m[0])?"/年":""),metric:m[0].includes("出货")?"出货量":"产能"};
}

function status(text:string){
  if(/尚未|并未|否认|未曾|不实|辟谣|没有|未能|未获|未完成|未(?:曾|有|与|签|启动|投资|开工|量产|投产|发布|达成|交付|取得|获批|中标|收购)|不再|并无|无意|尚无|not yet|did not|has not|will not|denies|denied/i.test(text))return "否认或未实现";
  if(/终止|取消|撤回|撤销|暂停|延期|推迟|中止|叫停|suspend|delay|cancel/i.test(text))return "中止或延期";
  if(/传闻|据传|据悉|消息人士|据报|或将|可能|尚待|有望|据称|reportedly|rumou?r/i.test(text))return "待核实";
  if(/预计|计划|规划(?:中|建设|投产|产能)|拟|意向|有意|将于|将(?:在|投资|推出|启动|加大|达|完成|投产|量产|发布|收购|签署|建设|招聘|扩产|上线|开源)|或推|目标|草案|征求意见|候选人|计划中|propos|plans? to|expected/i.test(text))return "计划或预期";
  return "来源陈述";
}

type Occurrence={key:string;name:string;kind:string;start:number;end:number};
function event(category:string,stage:string,trigger:string,offset:number,field:Field,quote:string,hits:Occurrence[]){
  const orgs=hits.filter(h=>h.kind==="企业"||h.kind==="机构"||
    (h.kind==="人物"&&["产品发布","人才招聘","技术研发"].includes(category)));
  const before=orgs.filter(h=>h.end<=offset);
  const last=before.at(-1);
  const pair=category==="商业合作"&&before.length>=2&&/[与和、及]/.test(quote.slice(before.at(-2)!.end,last!.start));
  const actor=pair?before.at(-2):last;
  const collective=/两家.*共融资|合计融资|多家.*共计/.test(quote);
  const gap=actor?quote.slice(actor.end,offset):"";
  const spokesperson=/^(?:\s*CEO|董事长|轮值董事长|首席执行官|总裁)/i.test(gap);
  const actorKey=actor&&!collective&&gap.length<=60&&
    (spokesperson||!/[。；：]|(?:称|表示|报道)[^，]*[，：]/.test(gap))?actor.key:null;
  const mixedMoney=eventRules.some(([other,,rule])=>other!==category&&
    ["投资扩产","投融资","招投标","商业合作"].includes(other)&&rule.test(quote));
  const cash=collective||mixedMoney||/未披露融资金额/.test(quote)?null:money(quote,category);
  const scale=["生产交付","投资扩产"].includes(category)?capacity(quote):null;
  const dates=[...quote.matchAll(/(?:19|20)\d{2}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)?|(?:今年|明年|年底|上半年|下半年|未来[一二三四五六七八九十\d]+年)/g)];

  const clauseStart=Math.max(quote.lastIndexOf("，",offset),quote.lastIndexOf(",",offset))+1;
  const tail=quote.slice(offset+trigger.length).split(/，|,(?!\d)/)[0]!;
  const clause=quote.slice(clauseStart,offset+trigger.length)+tail;
  const leadDate=quote.match(/^(?:19|20)\d{2}年(?:\d{1,2}月(?:\d{1,2}日)?)?(?=[，,])/);
  const time=dates.filter(d=>d.index>=clauseStart&&d.index<clauseStart+clause.length)
    .sort((a,b)=>Math.abs(a.index-offset)-Math.abs(b.index-offset))[0]?.[0]??leadDate?.[0]??null;
  const state=status(clause);
  const regions=hits.filter(h=>h.kind==="地区"&&/(?:位于|落户|在|于|落地|对|\bin )[^，。；]{0,6}$/i.test(quote.slice(0,h.start)));
  const place=regions.length===1?regions[0]!.name:null;
  const round=category==="投融资"?quote.match(/(?:种子|天使|(?:Pre-)?[A-H]\d?\+?|战略)\s*轮/i)?.[0]??null:null;
  const partners=category==="商业合作"&&actorKey&&state!=="否认或未实现"?orgs.filter(o=>o.key!==actorKey&&
    /(?:与|和|同|联合)[^。，；]{0,17}$/.test(quote.slice(0,o.start))).map(o=>o.key):[];
  return {category,stage,actor_key:actorKey,entity_keys:[...new Set(hits.map(h=>h.key))],
    status:state,amount:cash?.value??null,currency:cash?.currency??null,capacity:scale?.value??null,
    capacity_unit:scale?.unit??null,time_expression:time,evidence_field:field,quote,
    details:{trigger,round,place,amount_text:cash?.raw??null,modifier:cash?.modifier??null,
      capacity_text:scale?.raw??null,metric:scale?.metric??null,partners:[...new Set(partners)]},
    confidence:!actorKey||state==="待核实"?"待复核":"已匹配主体"};
}

export function extractIndustry(title:string,summary:string){
  const entities=resolve(title,summary);
  const events=new Map<string,ReturnType<typeof event>>();
  for(const field of ["summary","title"] as const){
    const source=field==="title"?title:summary;
    for(const m of source.matchAll(/(?:[^。！？；\n!?;.]+|\.(?!\s|$))+/gu)){
      const quote=m[0].trim();
      if(!quote)continue;
      const start=m.index+m[0].indexOf(quote);
      const hits=entities.flatMap(e=>e.mentions.filter(s=>s.field===field&&s.start>=start&&s.end<=start+quote.length)
        .map(s=>({key:e.key,name:e.name,kind:e.kind,start:s.start-start,end:s.end-start}))).sort((a,b)=>a.start-b.start);
      if(!hits.length)continue;
      for(const [category,stage,rule] of eventRules){
        // One disclosed investment and its capacity expansion often describe
        // the same project. Keep the amount on the investment record only.
        if(stage==="扩充产能"&&eventRules.some(([,s,r])=>s==="投资建设"&&r.test(quote)))continue;
        const match=rule.exec(quote);
        if(!match)continue;
        if(category==="产品发布"&&/发布.{0,40}(?:研究|法案|草案|论文|招聘|招标|声明|公告|判决|报告|周报|政策|新规|征求意见|调查结果|早期发现|系列第|Advent 系列)|推出.{0,20}奖学金/.test(quote))continue;
        const item=event(category,stage,match[0],match.index,field,quote,hits);
        // Repeated headline/summary references are one lead. Retain a separate
        // correction and plan rather than silently upgrading either to a fact.
        if(field==="title"&&[...events.values()].some(prev=>prev.category===category&&prev.stage===stage&&
          prev.status===item.status&&prev.actor_key===item.actor_key&&
          (prev.actor_key||prev.entity_keys.some(k=>item.entity_keys.includes(k)))&&(!item.amount||item.amount===prev.amount)))continue;
        const key=sha256(JSON.stringify([category,stage,item.actor_key,item.status,item.amount,item.time_expression,quote]));
        if(!events.has(key))events.set(key,item);
      }
    }
  }
  return {entities,events:[...events].map(([event_key,entry])=>({event_key,...entry}))};
}

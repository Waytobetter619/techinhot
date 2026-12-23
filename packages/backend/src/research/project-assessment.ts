import {z} from "zod";
import {sha256} from "../lib/ids.ts";
import {guardedFetch,requireOk} from "../lib/http-fetch.ts";

// Evidence is tied to a single Git commit. Never execute a repository command.
export async function fetchPublic(url:string){
  const response=requireOk(await guardedFetch(url,{maxBytes:4_000_000,timeoutMs:13000,maxRedirects:0}));
  if(response.truncated)throw new Error("仓库证据不完整");
  return response.text();
}

export async function inspectSnapshot(repo:string,sha:string,read=fetchPublic){
  if(!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo)||/\/\.{1,2}$/.test(repo)||!/^[a-f0-9]{40}$/.test(sha))throw new Error("仓库标识无效");
  const tree=z.object({truncated:z.literal(false),tree:z.array(z.object({
    type:z.string(),path:z.string(),size:z.number().optional(),mode:z.string()
  }))}).parse(JSON.parse(await read("https://api.github.com/repos/"+repo+"/git/trees/"+sha+"?recursive=1")));
  const files=tree.tree.filter(i=>i.type==="blob"&&i.mode.startsWith("100")&&i.size).map(i=>i.path);
  const file=(pattern:RegExp)=>files.find(p=>pattern.test(p));
  const root=file(/^readme(?:\.md|\.rst|\.txt)?$/i);
  const doc=root?await read("https://raw.githubusercontent.com/"+repo+"/"+sha+"/"+root):"";
  const url="https://github.com/"+repo+"/blob/"+sha+"/";
  const checks:{name:string;path:string|null;url:string|null}[]=[];
  function check(name:string,path?:string,line?:number){
    checks.push({name,path:path??null,url:path?url+path.split("/").map(encodeURIComponent).join("/")+(line?"#L"+line:""):null});
  }
  function documented(name:string,pattern:RegExp){
    const line=doc.split("\n").findIndex(t=>pattern.test(t));
    check(name,line>=0?root:undefined,line+1);
  }
  check("源代码",file(/\.(py|rs|cpp|cc|go|jl|java|ts|js|cu|r|m)$/i));
  check("依赖清单",file(/(^|\/)(requirements[^/]*\.txt|pyproject\.toml|environment\.ya?ml|package\.json|Cargo\.toml|go\.mod|Dockerfile)$/i));
  check("版本锁定文件",file(/(^|\/)(uv\.lock|poetry\.lock|package-lock\.json|yarn\.lock|Cargo\.lock|conda-lock\.yml|pnpm-lock\.yaml)$/i));
  documented("执行示例",/(?:^|\s)(?:python3?|torchrun|bash|uv run|accelerate launch|npm run|docker run|cargo run)\s+\S/i);
  documented("数据与输入",/wikitext|fineweb|imagenet|dataset|--(?:data|input)[-_ ]|数据集/i);
  check("评测入口",file(/(^|\/)(eval(?:uate)?|bench(?:mark)?|reproduce)([._-][^/]*)?\.(?:py|sh|jl|ts|rs)$/i));
  check("自动化测试",file(/(^|\/)(test[s]?\/[^/]+|test_[^/]+|[^/]+[._-]test)\.(py|sh|go|js|ts|rs)$/i));
  check("持续集成配置",file(/^\.github\/workflows\/[^/]+\.ya?ml$/i));
  documented("随机种子说明",/--seed\b|random seed|manual_seed|随机种子/i);
  const count=checks.filter(c=>c.path).length;
  const level=!checks[0]?.path?"未发现代码入口":!checks[1]?.path||!checks[3]?.path?"运行准备存在缺口":
    !checks[4]?.path||!checks[5]?.path?"有运行线索，评测条件待补":"具备复现准备线索";
  const licence=file(/^licen[cs]e(?:\.[\w-]+)?$/i);
  const intro=doc.split("\n").filter(line=>line.length>=30&&!/^(?:\[|!|\s{3}|\||https?:)/.test(line)).join(" ");
  return {sha,checks,count,level,license:licence?url+licence:null,readme:root?url+root:null,
    overview:intro.replace(/\([^)]*https?:\/\/[^)]*\)/g,"").replace(/[#*_\[\]]/g," ").replace(/\s+/g," ").slice(0,2400)};
}

// A bilingual concept match widens retrieval. Only a grounded model decision may infer a link
// without the project name. In particular, “批量化” is not evidence of tensor quantization.
export const concepts=[
  ["低精度量化",/低比特|低精度|(?<!批)量化|quantiz|quantis|\bgguf\b|\b(?:fp|int)[248]\b|[2348][ -]?bit\b/i],
  ["模型压缩",/模型压缩|model compression|压缩模型|pruning|剪枝|稀疏化|sparsity/i],
  ["优化约束",/预算约束|约束优化|budget constraint|constrained optimi|riemannian|黎曼|exact budget/i],
  ["大模型",/大模型|语言模型|\bllms?\b|language model/i],
  ["推理部署",/推理加速|inference|deployment|端侧部署|模型部署/i],
  ["图像分割",/segmentation|图像分割|分割模型|像素分割/i],
  ["多模态",/multimodal|多模态|vision.language/i],
  ["检索增强",/检索增强|retrieval.augmented|\bRAG\b/i],
  ["机器人",/robotic|机器人|具身智能|embodied/i],
  ["强化学习",/强化学习|reinforcement learning|\bRLVR\b/i]
] as const;
export type Candidate={id:string;digest:string;title:string;source:string;url:string;at:string;text:string;direct:boolean};
export function shortlist(repo:string,title:string,overview:string,docs:Candidate[],expansions:string[]=[]){
  const name=repo.split("/")[1]!;
  const exact=new RegExp("(?<![a-z0-9])"+name.replace(/\./g,"\\.")+"(?![a-z0-9])","i");
  const profile=title+" "+overview;
  const themes=concepts.filter(([,rx])=>rx.test(profile));
  const phrases=[...new Set([...expansions.map(v=>v.toLowerCase()),...(profile.toLowerCase().match(/[a-z]{6,}/g)??[]).filter(w=>
    !/^(should|source|github|implementation|available|example|through|method|using|research|paper|models|following|between|project|different|results|provide|dataset|training|support|without|weight|based|default|running|package|license|please|readme)$/.test(w))])].slice(0,45);
  const seen=new Set<string>(),urls=new Set<string>();
  const rows=docs.flatMap(d=>{
    if(d.direct)return [];
    const content=(d.title+" "+d.text).replace(/https?:\/\/\S+/g," ").replace(/\s+/g," ");
    let pos=content.search(exact);
    const named=pos>=0;
    const ranges=new Set<number>();
    if(named){
      const re=new RegExp(exact.source,"gi");
      for(const hit of content.matchAll(re)){ranges.add(hit.index);if(ranges.size>=10)break;}
    }
    for(const [,rx] of themes){const i=content.search(rx);if(i>=0)ranges.add(i);}
    const lower=content.toLowerCase();
    for(const word of phrases){const i=lower.indexOf(word);if(i>=0)ranges.add(i);}
    let best:string[]=[];let snippet="";
    for(pos of ranges){
      const segment=content.slice(Math.max(0,pos-150),pos+270);
      if(named&&!exact.test(segment))continue;
      const hits=[...themes.filter(([,rx])=>rx.test(segment)).map(([k])=>k),
        ...phrases.filter(w=>segment.toLowerCase().includes(w)).slice(0,4)];
      if(!snippet||hits.length>best.length){best=hits;snippet=segment;}
    }
    if(!named&&best.length<2)return [];
    const {text,direct,...rest}=d;
    return [{...rest,project:name,named,hints:best,snippet,key:sha256([d.id,d.digest,repo,snippet].join("|"))}];
  }).sort((a,b)=>Number(b.named)-Number(a.named)||b.hints.length-a.hints.length||b.at.localeCompare(a.at));
  return rows.filter(r=>{
    const url=r.url.split(/[?#]/)[0]!,fingerprint=sha256(r.title.toLowerCase().replace(/[\s\p{P}]/gu,""));
    if(urls.has(url)||seen.has(fingerprint))return false;
    urls.add(url);seen.add(fingerprint);return true;
  }).slice(0,12);
}
export type Hit=ReturnType<typeof shortlist>[number];
const evaluation=z.object({
  index:z.number().int().nonnegative(),relation:z.enum(["project","method","unrelated"]),
  quote:z.string().trim().min(4).max(160).transform(v=>v.replace(/\s+/g," ")),reason:z.string().trim().min(2).max(160),
  stage:z.enum(["mention","artifact","pilot","deployed","paid"])
});
export const judgment=z.object({matches:z.array(z.unknown()).max(12).transform(items=>items.flatMap(item=>{
  const valid=evaluation.safeParse(item);
  if(valid.success)return [valid.data];
  const negative=evaluation.pick({index:true}).extend({relation:z.literal("unrelated")}).safeParse(item);
  return negative.success?[{...negative.data,quote:"",reason:"",stage:"mention" as const}]:[];
}))});
export type Finding=Hit & {relation:"project"|"method"|"candidate";quote:string;reason:string;
  stage:"mention"|"artifact"|"pilot"|"deployed"|"paid";decision:"pending"|"accepted"|"rejected"};
const signals={artifact:/released|available|quants\b|gguf|weights|checkpoint|发布|开源|集成|权重|上线/i,
  pilot:/\bpilot\b|试点|试用|试运行|验证项目/i,deployed:/in production|deployed|生产环境|投产|正式部署/i,
  paid:/paid customer|signed contract|purchase order|付费客户|采购合同|中标金额|签订合同|订单金额/i};
export function ground(rows:Hit[],output?:z.infer<typeof judgment>):Finding[]{
  return rows.flatMap<Finding>((row,index)=>{
    const found=output?.matches.filter(m=>m.index===index)??[];
    const match=found.length===1&&row.snippet.includes(found[0]!.quote)?found[0]:undefined;
    if(match?.relation==="unrelated")return [];
    if(!match)return row.named&&row.hints.length?[{...row,relation:"candidate",quote:"",reason:"仅有名称和主题重合，模型未核实",stage:"mention",decision:"pending"}]:[];
    const relation=match.relation==="project"&&row.named&&match.quote.toLowerCase().includes(row.project.toLowerCase())?"project":"method";
    let stage=match.stage;
    if(relation!=="project"||stage==="mention"||!signals[stage].test(match.quote)||
      !match.quote.toLowerCase().includes(row.project.toLowerCase())||
      /(?:\bnot\b|\bno\b|would|interest in|requests? for|plans? to|expected|rumou?r|否认|未|没有|拟|计划|有望|传闻|尚无)/i.test(match.quote))stage="mention";
    return [{...row,relation,reason:match.reason,quote:match.quote,stage,decision:"pending"}];
  });
}

export function maturity(rows:Finding[]){
  const list=rows.filter(r=>r.relation==="project"&&r.decision!=="rejected");
  const accepted=list.filter(r=>r.decision==="accepted");
  const stages=["mention","artifact","pilot","deployed","paid"] as const;
  const labels=["只有讨论","可见产物或集成线索","出现试点线索","出现生产部署线索","出现付费或采购线索"];
  const rank=(items:Finding[])=>Math.max(-1,...items.map(i=>stages.indexOf(i.stage)));
  const best=rank(list),approved=rank(accepted);
  const sources=new Set(list.filter(i=>stages.indexOf(i.stage)===best).map(i=>new URL(i.url).hostname.replace(/^www\./,""))).size;
  return {inferred:labels[best]??"证据不足",reviewed:labels[approved]??"尚无已核实采用证据",sources,
    gap:best<2?"缺少试点、生产部署和付费凭据":best<4?"需要买方确认和实际付款凭据":"仍需合同履行、持续收入和续约证据"};
}

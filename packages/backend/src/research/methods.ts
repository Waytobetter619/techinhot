import projects from "../../../../industry/evidence/research-projects.json" with {type:"json"};
import {z} from "zod";
import {sql} from "../db.ts";
import {audit,Conflict} from "../audit.ts";
import {sha256} from "../lib/ids.ts";
import {publicKnowledge} from "../publication/knowledge.ts";
import {config} from "../config.ts";
import {concepts} from "./project-assessment.ts";
import {newsQuery} from "./traces.ts";
import {inference} from "./project-worker.ts";

export type Profile={key:string;repo:string;paper:string;title:string;overview:string;date:string;sha:string;source:string;cited?:boolean};
type Document={id:string;title:string;revision:string;body:string;date:string;links?:{papers?:string[];repositories?:string[]}};
export const scanInput=z.object({confirmed:z.literal(true),query:z.string().trim().max(100).default("")}).strict();
export const decisionInput=z.object({confirmed:z.literal(true),id:z.string().regex(/^[a-f0-9]{64}$/),
  version:z.string().max(50),decision:z.enum(["accepted","rejected"])}).strict();

export async function catalog(){
  const result=new Map<string,Profile>();
  const add=(p:Omit<Profile,"key">)=>{
    if(!/^[\w.-]+\/[\w.-]+$/.test(p.repo)||!/^\d{4}\.\d{4,5}$/.test(p.paper))return;
    const key=sha256(JSON.stringify(p));
    result.set(p.paper+"/"+p.repo,{...p,key});
  };
  const mentions=await sql`SELECT m.paper_title,m.paper_url,m.repos,m.published_at,m.article_id,p.summary
    FROM paper_github_mentions m JOIN (${publicKnowledge()}) p ON p.article_id=m.article_id AND p.url=m.paper_url
    WHERE cardinality(m.repos)>0 ORDER BY m.published_at DESC LIMIT 2000`;
  for(const m of mentions){
    const id=m.paper_url.match(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?$/i)?.[1];
    if(id)for(const repo of m.repos)add({repo,paper:id,title:m.paper_title,overview:m.summary,date:m.published_at.toISOString().slice(0,10),sha:"",source:m.article_id});
  }
  // The author links the repository. The news item need only cite the paper.
  // This is not evidence of usage, or of a commit existing on the news date.
  const anchors=await sql`SELECT n.id,n.digest,n.links FROM (${newsQuery(true)}) n ORDER BY n.at DESC,n.id`;
  for(const p of projects){
    const a=anchors.find(n=>Array.isArray(n.links?.papers)&&n.links.papers.includes(p.paper));
    if(a)add({paper:p.paper,title:p.title,repo:p.repo,sha:p.sha,date:p.date,
      overview:"",source:a.id+":"+a.digest,cited:true});
  }
  const rows=await sql`SELECT n.id,c.repo,c.paper_id,c.paper_title,c.commit_sha,to_char(c.paper_date,'YYYY-MM-DD') AS day,
      coalesce(a.result->'snapshot'->>'overview','') AS overview,n.digest
    FROM (${newsQuery(true)}) n JOIN paper_news_checks c ON n.id=c.article_id AND c.news_digest=n.digest
    LEFT JOIN project_assessments a ON a.repo=c.repo AND a.origin='trace/'||n.id||'.'||c.paper_id||'.'||n.digest AND a.commit_sha=c.commit_sha
    WHERE c.commit_at<=n.at AND c.paper_date<=n.at ORDER BY c.checked_at,n.id`;
  for(const r of rows)add({repo:r.repo,paper:r.paper_id,title:r.paper_title,overview:r.overview,
    date:r.day,sha:r.commit_sha,source:r.id+":"+r.digest});
  return new Map([...result.values()].map(p=>[p.key,p]));
}

// Sparse bilingual vectors. Keep distinctive technical tokens alongside concept
// dimensions. Generic product words and a single shared concept are insufficient.
const specific=[
  ["低秩适配",/low[- ]rank adaptation|低秩适配|低秩自适应/i],
  ["元学习",/meta[- ]learning|元学习/i],["快速适应",/fast adaptation|快速适应/i],
  ["奇异向量",/singular vector|奇异向量/i],["典型相关",/canonical correlation|典型相关/i],
  ["超参迁移",/hyperparameter transfer|超参(?:数)?迁移/i],["零样本",/zero[- ]shot|零样本/i],
  ["合成指令",/self.generated instructions|自生成指令|合成指令/i],
  ["智能体框架",/agent harness|智能体框架/i],["递归改进",/recursive self.improvement|递归自我改进/i],
  ["递归语言模型",/recursive language model|递归语言模型/i],
  ["电磁模型",/electromagnetic model|电磁模型/i],["信号理解",/signal understanding|信号理解/i],
  ["算子优化",/kernel optimization|算子优化|内核优化/i],["昇腾处理器",/ascend npu|昇腾芯片|昇腾处理器/i],
  ["预测表征",/predictive representation|预测表征/i],["全局最优",/global optim|全局最优/i],
  ["表征假说",/representation hypothesis|表征假说/i],["特征几何",/feature geometry|特征几何/i],
  ["特征叠加",/superposition|特征叠加/i],["机器人策略",/robot policy|机器人策略/i],
  ["标量量化",/scalar quanti[sz]|标量量化/i],["离散采样",/gumbel[- ]softmax|离散采样/i],
  ["分组量化",/group.wise quant|k.quant|分组量化/i],["量化格式",/\bggufs?\b|量化格式/i],
  ["预算等式",/exact (?:equality )?budget|精确预算|等式预算/i],["流形约束",/riemannian|黎曼流形/i],
  ["低位宽",/\b[1234][ -]?bits?\b|低比特|低位宽|低精度/i],["二值权重",/binary weights?|二值权重/i],
  ["训练后压缩",/post.training quant|训练后量化|\bptq\b/i],["多专家",/\bmoe\b|混合专家/i],
  ["注意力机制",/attention mechanism|注意力机制/i],["策略奖励",/reward model|奖励模型/i]
] as const;
const stop=/^(?:source|models?|learning|method|training|quality|research|systems?|through|between|available|including|implementation|github|papers?|release|results?|performance|without|support|directly|different|language|simple|existing|quantization|quantisation|really|problem|example|approach|using|efficient|improve|arxiv|weights?|before|inference|quantized|compression|overview|project|version)$/;
function vector(text:string){
  const terms=new Map<string,number>();
  for(const [k,re] of concepts)if(re.test(text))terms.set(k,1);
  for(const [k,re] of specific)if(re.test(text))terms.set(k,3);
  for(const word of text.toLowerCase().match(/[a-z][a-z0-9-]{5,}/g)??[])if(!stop.test(word))terms.set(word,0.65);
  return terms;
}
function signature(p:Profile){
  const name=p.repo.split("/")[1]!.replace(/\./g,"\\.");
  const label=p.title.split(":")[0]!.trim();
  return {p,v:vector(p.title+" "+p.overview),title:vector(p.title),name:new RegExp("(?<![a-z0-9])"+name+"(?![a-z0-9])","i"),
    label:label.length>=3?label.toLowerCase():""};
}

export function retrieval(profiles:Profile[]){
  const items=profiles.map(signature),index=new Map<string,Set<number>>();
  items.forEach(({v},i)=>v.forEach((_,key)=>{
    if(!index.has(key))index.set(key,new Set());
    index.get(key)!.add(i);
  }));
  return (d:Document)=>{
    const corpus=(d.title+" "+d.body).normalize("NFKC").replace(/\s+/g," ");
    const lower=corpus.toLowerCase(),text=corpus.replace(/https?:\/\/\S+/g," ");
    const allowed=new Map<number,boolean>();
    const found=new Map<number,{profile:string;snippet:string;score:number;hints:string[]}>();
    for(let pos=0;pos<text.length;pos+=340){
      const snippet=text.slice(pos,pos+500),v=vector(snippet);
      const scores=new Map<number,string[]>();
      for(const t of v.keys())for(const i of index.get(t)??[]){
        if(!scores.has(i))scores.set(i,[]);
        scores.get(i)!.push(t);
      }
      for(const [i,hints] of scores){
        const item=items[i]!,p=item.p;
        if(hints.length<2||!hints.some(t=>v.get(t)===3||/^[a-z]/.test(t))||!hints.some(t=>v.get(t)!>=1)&&hints.length<4)continue;
        if(!allowed.has(i))allowed.set(i,p.date<=d.date&&!p.source.startsWith(d.id+":")&&p.source!==d.id&&
          !lower.includes(p.paper)&&!lower.includes(p.repo.toLowerCase())&&!item.name.test(corpus)&&
          !(item.label&&lower.includes(item.label))&&!d.links?.papers?.includes(p.paper)&&!d.links?.repositories?.includes(p.repo));
        if(!allowed.get(i))continue;
        const sum=hints.reduce((s,t)=>s+v.get(t)!*(item.title.has(t)?1.5:1)*(1+Math.log((items.length+1)/(1+index.get(t)!.size))),0);
        if(sum<3.4)continue;
        const score=Math.min(99,Math.round(100*sum/(sum+5)));
        if(score>(found.get(i)?.score??0))found.set(i,{profile:p.key,snippet,score,hints:hints.slice(0,10)});
      }
    }
    return [...found.values()].sort((a,b)=>b.score-a.score).slice(0,5);
  };
}

const judgments=z.object({matches:z.array(z.object({index:z.number().int(),relation:z.enum(["method","adjacent","unrelated"]),
  span:z.number().int().optional(),quote:z.string().max(200).default(""),reason:z.string().max(240).default("")})).max(24)});
// Select a numbered passage so normalizing math or punctuation cannot fabricate a quotation.
function passages(text:string){
  const parts:string[]=[];
  for(let start=0;start<text.length;){
    let end=Math.min(start+180,text.length);
    if(end<text.length){
      const boundary=Math.max(text.lastIndexOf(" ",end),text.lastIndexOf("。",end));
      if(boundary>start+95)end=boundary+1;
    }
    parts.push(text.slice(start,end));start=end;
  }
  return parts;
}
export function validated(matches:z.infer<typeof judgments>["matches"],index:number,snippet:string){
  const unique=matches.filter(m=>m.index===index);
  const m=unique[0];
  if(unique.length!==1||!m)return;
  if(m.relation==="unrelated")return {relation:"unrelated",quote:"",reason:""};
  const quote=m.span===undefined?m.quote:passages(snippet)[m.span];
  if(quote&&quote.trim().length>=6&&snippet.includes(quote)&&m.reason.trim())return {...m,quote};
}
const revision=sql`p.digest||':'||a.revision::text`;
export async function scanMethods(query="",assess=false){
  if(process.env.COLLECT_ENABLED!=="true")throw new Conflict("未开启采集");
  const profiles=await catalog(),rank=retrieval([...profiles.values()]);
  let scanned=0,found=0,reviewed=0;
  if(!profiles.size)return {scanned,found,reviewed};
  const rows=await sql<Document[]>`SELECT p.article_id AS id,p.title,${revision} AS revision,
    to_char(p.published AT TIME ZONE 'UTC','YYYY-MM-DD') AS date,
    left(p.summary||' '||coalesce(a.body_text,a.excerpt,''),100000) AS body,
    coalesce(a.raw->'latent',a.raw->'citations') AS links
    FROM (${publicKnowledge()}) p JOIN articles a ON a.id=p.article_id
    WHERE p.channel='news' AND p.source_id<>'arxiv-sanity' AND p.published<=now()
    AND (${!query} OR position(lower(${query}) in lower(concat_ws(' ',p.title,p.url,p.summary)))>0)
    ORDER BY p.published DESC,p.article_id LIMIT 1500`;
  const hits=rows.flatMap(d=>{
    scanned++;
    return rank(d).map(h=>({...h,article_id:d.id,revision:d.revision,
      fingerprint:sha256(JSON.stringify([d.id,d.revision,h.profile,h.snippet]))}));
  });
  if(hits.length){
    const inserted=await sql`INSERT INTO method_links(fingerprint,article_id,revision,profile,score,hints,snippet)
      SELECT x.* FROM jsonb_to_recordset(${sql.json(hits)}::jsonb)
      x(fingerprint text,article_id text,revision text,profile text,score int,hints text[],snippet text)
      ON CONFLICT DO NOTHING`;
    found=inserted.count;
  }
  if(assess&&config.modelCallsEnabled&&hits.length){
    const batch=await sql`SELECT * FROM method_links WHERE fingerprint=ANY(${hits.map(h=>h.fingerprint)}::text[])
      AND decision='pending' AND relation='candidate' ORDER BY score DESC,fingerprint LIMIT 12`;
    // Keep one research target per prompt. A mixed prompt allowed evidence
    // from a different paper to influence the explanation of the first.
    const groups=[...new Set(batch.map(h=>h.profile))].slice(0,4);
    for(const target of groups){
      const group=batch.filter(h=>h.profile===target);
      const items=group.map(({profile,snippet},index)=>{
        const p=profiles.get(profile)!;
        return {index,spans:passages(snippet).map((text,id)=>({id,text})),title:p.title,abstract:p.overview.slice(0,960)};
      });
      const data=await inference("methods:"+sha256(JSON.stringify(items)),"blind",judgments,
        '逐条核对没有名称或直链的报道与论文。只输出 {"matches":[{"index":0,"relation":"method","span":0,"reason":"中文依据与差异"}]}。每个 index 必须一次。仅将本条 spans 与本条 title 和 abstract 比较，禁止跨条借用事实。共同描述同一独特机制或多项相同的具体步骤为 method，同一具体应用或部署格式但方法未证实为 adjacent，泛主题、否定或无关为 unrelated。不得推断使用该项目或商业采用。span 必须从本条 spans 选择最能证明判断的原文片段 id，禁止自行重写或拼接。若只引述其他方法或共同背景，不能认定方法一致，reason 在100字内。',items,3200);
      for(const [i,h] of group.entries()){
        const m=validated(data.matches,i,h.snippet);
        if(!m)continue;
        const updated=await sql`UPDATE method_links SET relation=${m.relation},quote=${m.quote},reason=${m.reason},updated_at=now()
          WHERE fingerprint=${h.fingerprint} AND decision='pending' AND relation='candidate'`;
        reviewed+=updated.count;
      }
    }
  }
  return {scanned,found,reviewed};
}

export async function methodBoard(profiles:Map<string,Profile>,approved=false){
  const rows=await sql`SELECT l.*,p.title,p.url,p.published,p.source FROM method_links l
    JOIN (${publicKnowledge()}) p ON p.article_id=l.article_id JOIN articles a ON a.id=l.article_id
    WHERE l.revision=${revision} AND l.profile=ANY(${[...profiles.keys()]}::text[])
      AND (${!approved} OR l.decision='accepted')
    ORDER BY (l.decision='pending') DESC,(l.relation IN ('method','adjacent')) DESC,l.score DESC,p.published DESC,l.fingerprint`;
  return rows.map(r=>{
    const p=profiles.get(r.profile)!;
    return {id:r.fingerprint,version:r.updated_at.toISOString(),article:r.article_id,profile:p.key,repo:p.repo,
      paper:p.paper,paperTitle:p.title,sha:p.sha,title:r.title,url:r.url,date:r.published.toISOString(),revision:r.revision,
      hints:r.hints,score:r.score,relation:r.relation,decision:r.decision,quote:r.quote,reason:r.reason,snippet:r.snippet};
  });
}

export async function decideMethod(input:z.infer<typeof decisionInput>,actor:string){
  const current=(await methodBoard(await catalog())).find(r=>r.id===input.id);
  if(!current||input.version!==current.version)throw new Conflict("材料已变更，请刷新复核");
  if(input.decision==="accepted"&&!["method","adjacent"].includes(current.relation))
    throw new Conflict("缺少有效原句和语义依据");
  return sql.begin(async tx=>{
    const saved=await tx`UPDATE method_links SET decision=${input.decision},updated_at=now()
      WHERE fingerprint=${input.id} AND date_trunc('milliseconds',updated_at)=${new Date(current.version)}
      AND decision=${current.decision}`;
    if(!saved.count)throw new Conflict("已更新，请刷新");
    await audit(actor,"research.review-method",input.id,null,{decision:current.decision},{decision:input.decision},{db:tx});
    return {ok:true};
  });
}

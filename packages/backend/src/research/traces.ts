import {projectViews} from "./project-results.ts";
import {load} from "cheerio";
import {z} from "zod";
import {sql} from "../db.ts";
import {audit,Conflict} from "../audit.ts";
import {guardedFetch,requireOk} from "../lib/http-fetch.ts";
import {citationLinks,latentSchema} from "../sources/references.ts";
import {publicKnowledge} from "../publication/knowledge.ts";
import {webAddress,type Evidence} from "./techin.ts";

const refs=latentSchema.pick({papers:true,repositories:true});
export const traceInput=z.object({
  id:z.string().min(1).max(200),digest:z.string().regex(/^[a-f0-9]{32}$/),
  paper:refs.shape.papers.element,repo:refs.shape.repositories.element.transform(s=>s.toLowerCase()),
  confirmed:z.literal(true)
}).strict();

type News={id:string;title:string;url:string;source:string;at:Date;digest:string;links:unknown};
type Proof={article_id:string;paper_id:string;repo:string;paper_title:string;paper_date:string;
  paper_version:number|null;version_date:string|null;commit_sha:string;commit_at:Date;commit_subject:string;
  checked_at:Date;news_digest:string|null;commits_7d:number|null;commits_prior_28d:number|null};

export function newsQuery(visible:boolean){
  const links=sql`CASE WHEN a.source_id='rss-latent-space' THEN a.raw->'latent' ELSE a.raw->'citations' END`;
  return sql`SELECT a.id,${visible?sql`p.title`:sql`a.title`} AS title,a.url,s.name AS source,a.published_at AS at,
    md5(jsonb_build_array(a.id,a.revision,a.url,a.title,extract(epoch from a.published_at),${links})::text) AS digest,
    ${links} AS links
    FROM articles a JOIN sources s ON s.id=a.source_id
    ${visible?sql`JOIN (${publicKnowledge()}) p ON p.article_id=a.id AND p.url=a.url AND p.source_id=a.source_id`:sql``}
    WHERE s.enabled AND s.participation_mode='editorial' AND s.kind='rss'
      AND a.published_at<=now() AND (a.raw?'latent' OR a.raw?'citations')
      AND ${links}->'papers'->0 IS NOT NULL`;
}

async function read(url:string){
  const response=requireOk(await guardedFetch(url,{maxBytes:1_500_000,timeoutMs:10000,maxRedirects:0}));
  if(response.truncated)throw new Error("truncated");
  return response.text();
}

function parsePaper(body:string,paper:string,repo:string){
  const $=load(body);
  const meta=(key:string)=>$('meta[name="citation_'+key+'"]').attr("content")?.trim()??"";
  const title=meta("title"),date=meta("date").replaceAll("/","-"),revision=meta("online_date").replaceAll("/","-");
  const version=Number($("a").toArray().map(a=>$(a).text().trim()).find(t=>t.startsWith("arXiv:"+paper+"v"))?.split("v").at(-1));
  if(meta("arxiv_id")!==paper||!title||!Number.isSafeInteger(version)||version<1||!z.iso.date().safeParse(date).success||
    !z.iso.date().safeParse(revision).success||revision<date)throw new Conflict("论文编号、版本或日期无法核实。");
  const text=$("blockquote.abstract a[href],td.comments a[href]").toArray()
    .map(el=>$(el).attr("href")??"").filter(href=>/^https?:\/\/(www\.)?github\.com\/[^\s]+$/i.test(href)).join(" ");
  if(!citationLinks(text).repositories.includes(repo))throw new Conflict("论文摘要和作者备注未明确引用这个仓库。同篇提及不能建立关联。");
  return {title,date,revision,version};
}

// A human names both ends first. Neither page loads nor links inside the upstream HTML initiate requests.
export async function verifyTrace(input:z.infer<typeof traceInput>,actor:string,fetchText=read){
  const {id,repo,paper,digest}=traceInput.parse(input);
  const [news]=await sql<News[]>`${newsQuery(false)} AND a.id=${id}`;
  const links=refs.safeParse(news?.links).data;
  if(!news||!webAddress(news.url)||news.digest!==digest||!links?.papers.includes(paper)||!links.repositories.includes(repo))
    throw new Conflict("资讯已变更或未同时引用这两个标识，请重新核对。");
  const [prior]=await sql`SELECT 1 FROM paper_news_checks WHERE article_id=${id} AND paper_id=${paper}
    AND repo=${repo} AND news_digest=${digest}`;
  if(prior)return {verified:true};
  const get=async(url:string)=>{
    try{return await fetchText(url);}catch{throw new Conflict("暂时无法获取公开证据，请稍后重试。");}
  };
  const p=parsePaper(await get("https://arxiv.org/abs/"+paper),paper,repo);
  const day=news.at.toISOString().slice(0,10);
  if(p.revision>day||p.date>p.revision)throw new Conflict("当前论文版本晚于报道，无法用于当时的研判。");
  const endpoint="https://api.github.com/repos/"+repo+"/commits?per_page=1&until="+news.at.toISOString();
  let commit;
  try{
    const rows=JSON.parse(await get(endpoint));
    commit=z.object({sha:z.string().regex(/^[a-f0-9]{40}$/),html_url:z.string(),
      commit:z.object({committer:z.object({date:z.iso.datetime()}),message:z.string()})}).parse(rows[0]);
  }catch{throw new Conflict("未能核实报道当时的仓库提交。");}
  if(commit.html_url.toLowerCase()!=="https://github.com/"+repo+"/commit/"+commit.sha||
    Date.parse(commit.commit.committer.date)>+news.at)throw new Conflict("提交来源或时间不匹配。");
  const subject=commit.commit.message.split("\n")[0]!.slice(0,180);
  await sql.begin(async tx=>{
    const [fresh]=await tx<News[]>`${newsQuery(false)} AND a.id=${id} FOR SHARE OF a,s`;
    if(fresh?.digest!==digest)throw new Conflict("资讯发生变更，请重新核验。");
    const saved=await tx`INSERT INTO paper_news_checks(article_id,paper_id,repo,news_digest,paper_title,paper_version,
      paper_date,version_date,commit_sha,commit_at,commit_subject)
      VALUES(${id},${paper},${repo},${digest},${p.title},${p.version},${p.date},${p.revision},${commit.sha},${commit.commit.committer.date},${subject})
      ON CONFLICT (article_id,paper_id,repo) DO UPDATE SET news_digest=excluded.news_digest,paper_title=excluded.paper_title,
        paper_version=excluded.paper_version,paper_date=excluded.paper_date,version_date=excluded.version_date,
        commit_sha=excluded.commit_sha,commit_at=excluded.commit_at,commit_subject=excluded.commit_subject,checked_at=now()
      WHERE paper_news_checks.news_digest<>excluded.news_digest RETURNING article_id`;
    if(saved.length)await audit(actor,"research.verify-trace",id,null,null,{paper,repo,digest,version:p.version,sha:commit.sha},{db:tx});
  });
  return {verified:true};
}


function describe(n:News,p:Proof){
  const gap=Math.floor((+n.at-+p.commit_at)/86400000);
  const origin="trace/"+n.id+"."+p.paper_id+"."+n.digest;
  const alert=p.commits_7d!==null;
  const reason=alert?"原有预警记录了论文中的仓库引用，报道明确列出了论文和仓库。":
    "报道同时引用论文和仓库，论文第 "+p.paper_version+" 版的摘要或作者备注也明确引用该仓库。";
  const assessment=alert?"论文与代码活跃度预警有了可追踪的报道。":
    gap>7?"报道前已存在代码活动，所见提交距报道超过一周，不能据此判断近期升温。":
    "报道前一周内可见代码提交，建议核查具体改动和后续版本发布。";
  const evidence:Evidence[]=[
    {channel:"arXiv",title:p.paper_title,at:p.paper_date,reference:p.paper_id+(p.paper_version?"v"+p.paper_version:""),
      url:"https://arxiv.org/abs/"+p.paper_id+(p.paper_version?"v"+p.paper_version:"")},
    {channel:"GitHub",title:p.repo+" · "+(p.commit_subject||"默认分支提交"),at:p.commit_at.toISOString(),
      reference:p.commit_sha,url:"https://github.com/"+p.repo+"/commit/"+p.commit_sha},
    {channel:"资讯",title:n.title,at:n.at.toISOString(),reference:n.source,url:webAddress(n.url),
      relations:[{field:"关联依据",value:reason},{field:"研判",value:assessment},{field:"边界",value:"提交不等于论文复现、产品发布或商业落地。"}]}
  ];
  return {origin,repo:p.repo,paper:p.paper_id,reason,assessment,gap,alert,checkedAt:p.checked_at.toISOString(),
    versionDate:p.version_date,commits:p.commits_7d,baseline:p.commits_prior_28d,
    evidence:evidence.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))};
}

export async function traces(options:{visible?:boolean;id?:string;page?:number;size?:number}={}){
  const {visible=false,id,page=1,size=20}=options;
  const rows=await sql<News[]>`${newsQuery(visible)} ${id?sql`AND a.id=${id}`:sql``}
    ORDER BY a.published_at DESC,a.id LIMIT ${size+1} OFFSET ${(page-1)*size}`;
  const articles=rows.slice(0,size).filter(n=>webAddress(n.url));
  const ids=articles.map(n=>n.id);
  const papers=[...new Set(articles.flatMap(n=>refs.safeParse(n.links).data?.papers??[]))];
  const checks=await sql<Proof[]>`SELECT *,to_char(paper_date,'YYYY-MM-DD') AS paper_date,
    to_char(version_date,'YYYY-MM-DD') AS version_date,NULL::int AS commits_7d,NULL::int AS commits_prior_28d
    FROM paper_news_checks WHERE article_id=ANY(${ids}::text[]) ORDER BY paper_id,repo`;
  const alerts=await sql<Proof[]>`SELECT paper_id,repo,paper_title,to_char(paper_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS paper_date,
    NULL::int AS paper_version,NULL::text AS version_date,commit_sha,commit_at,'' AS commit_subject,detected_at AS checked_at,
    commits_7d,commits_prior_28d FROM paper_github_alerts WHERE paper_id=ANY(${papers}::text[])
    AND EXISTS (SELECT FROM sources WHERE id='arxiv-sanity' AND enabled) ORDER BY paper_id,repo`;
  const results=articles.flatMap(n=>{
    const links=refs.safeParse(n.links).data;
    if(!links)return [];
    const matches=new Map<string,ReturnType<typeof describe>>();
    for(const p of [...checks.filter(c=>c.article_id===n.id&&c.news_digest===n.digest),...alerts]){
      if(!links.papers.includes(p.paper_id)||!links.repositories.includes(p.repo)||+p.commit_at>+n.at||
        Date.parse(p.paper_date)>+n.at||!/^[a-f0-9]{40}$/.test(p.commit_sha))continue;
      matches.set(p.paper_id+"/"+p.repo,describe(n,p));
    }
    return [{id:n.id,digest:n.digest,title:n.title,url:n.url,source:n.source,at:n.at.toISOString(),
      papers:links.papers,repositories:links.repositories,chains:[...matches.values()]}];
  });
  const views=await projectViews(results.flatMap(r=>r.chains.map(c=>c.origin)),visible);
  return {rows:results.map(r=>({...r,chains:r.chains.map(c=>{
    const view=views.get(c.origin+"/"+c.repo);
    return {...c,project:view?.quality.sha===c.evidence.find(e=>e.channel==="GitHub")?.reference?view:undefined};
  })})),page,hasMore:rows.length>size};
}

export async function traceEvidence(key:string,repo:string){
  const match=/^([\w-]+)\.(\d{4}\.\d{4,5})\.([a-f0-9]{32})$/.exec(key);
  if(!match)return [];
  const {rows}=await traces({id:match[1]});
  if(rows[0]?.digest!==match[3])return [];
  const chain=rows[0]?.chains.find(c=>c.paper===match[2]&&c.repo===repo);
  if(!chain)return [];
  const result=chain.evidence,project=chain.project;
  if(project){
    const commit=result.find(e=>e.channel==="GitHub")!;
    commit.relations=[{field:"静态复现条件",value:project.quality.level+"，未执行代码。缺项包括 "+
      (project.quality.checks.filter(c=>!c.path).map(c=>c.name).join("、")||"暂无")},
      {field:"已核实采用线索",value:project.commercial.reviewed+"。"+project.commercial.gap}];
    for(const f of project.findings.filter(f=>f.decision==="accepted"))result.push({
      channel:"已复核语义关联",title:f.title,reference:f.source,at:f.at,url:f.url,
      relations:[{field:"关联范围",value:f.relation==="project"?"项目":"技术相关，未证实采用"}]});
  }
  return result;
}

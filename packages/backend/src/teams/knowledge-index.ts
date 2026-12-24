import {sql} from "../db.ts";
import {sha256} from "../lib/ids.ts";
import {publicKnowledge} from "../publication/knowledge.ts";
import {catalog} from "../research/methods.ts";
import projects from "../../../../industry/evidence/research-projects.json" with {type:"json"};

export type IndexItem={article_id:string;title:string;url:string;digest:string;content:string};
export const markerFor=(team:string,kb:string,id:string)=>"THK"+sha256(JSON.stringify([team,kb,id])).slice(0,32);

// Never import user watches or unpublished material into the shared index.
// Treat imported markdown as text, not active links, HTML or remote images.
function entry(article_id:string,title:string,url:string,version:string,parts:string[]):IndexItem {
  const content=[title,...parts,"原文 "+url].filter(Boolean).join("\n\n")
    .replace(/[<>!\[\]`]/g,c=>String.fromCharCode(c.charCodeAt(0)+65248));
  return {article_id,title,url,content,digest:sha256(JSON.stringify([version,content])).slice(0,32)};
}

export async function indexItems(ids?:string[]){
  const items=new Map<string,IndexItem>();
  const rows=await sql`SELECT p.*,CASE WHEN s.site_fulltext AND s.syndicate_fulltext
    THEN left(coalesce(nullif(a.body_text,''),a.excerpt,''),170000)
    ELSE left(coalesce(a.excerpt,''),800) END AS passage
    FROM (${publicKnowledge()}) p JOIN articles a ON p.article_id=a.id JOIN sources s ON p.source_id=s.id
    WHERE (${!ids} OR p.article_id=ANY(${ids??[]}::text[]))`;
  for(const p of rows){
    const parts=[p.summary,p.passage!==p.summary?p.passage:"","来源 "+p.source,
      "时间 "+p.published.toISOString(),"标签 "+p.tags.join(" · ")];
    items.set(p.article_id,entry(p.article_id,p.title,p.url,p.digest,parts));
  }
  if(ids&&!ids.some(id=>id.startsWith("arxiv:")||id.startsWith("github:")))return items;
  const profiles=new Set([...(await catalog()).values()].map(p=>p.paper+"/"+p.repo));
  for(const row of await sql`SELECT * FROM research_paper_texts`){
    const p=projects.find(p=>p.paper===row.paper&&p.snapshot===row.snapshot);
    if(!p||!profiles.has(p.paper+"/"+p.repo))continue;
    const paper="arxiv:"+p.paper,repo="github:"+p.repo;
    if((!ids||ids.includes(paper))&&sha256(row.abstract)===p.abstractHash)
      items.set(paper,entry(paper,p.title,"https://arxiv.org/abs/"+p.paper,p.snapshot,["arXiv "+p.paper,row.abstract]));
    if((!ids||ids.includes(repo))&&sha256(row.readme)===p.readmeHash)
      items.set(repo,entry(repo,p.repo,"https://github.com/"+p.repo+"/blob/"+p.sha+"/"+p.readmePath,
        p.sha,["GitHub "+p.sha,"论文 "+p.title,row.readme.slice(0,170000)]));
  }
  return items;
}

const fold=(s:string)=>s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu," ");

// A short Latin identifier must remain a whole token, even in mixed Chinese text.
// Avoid a regular expression built from user input ("C++", "C#", "v1.0").
export function phraseAt(text:string,query:string){
  const s=fold(text),q=fold(query);
  if(!q)return -1;
  const word=(c:string|undefined)=>!!c&&/[a-z0-9]/.test(c);
  for(let i=s.indexOf(q);i!==-1;i=s.indexOf(q,i+1)){
    if(word(q[0])&&word(s[i-1])||word(q.at(-1))&&word(s[i+q.length]))continue;
    return i;
  }
  return -1;
}

export function shortPhrase(query:string){
  const q=fold(query);
  return q.length>=2&&q.length<=36&&q.split(" ").length<=3&&
    !((q.includes(" ")||q.length>8)&&/\p{Script=Han}/u.test(q))&&
    /^[a-z0-9\p{Script=Han}][a-z0-9\p{Script=Han} +#._/-]*$/u.test(q)&&
    !/如何|哪些|什么|为何|是否|最近|进展|请问/.test(q)?q:"";
}

// Narrow a short lookup to verified titles, never to untrusted IDs in the query.
// Read only metadata for the first pass and revalidate the shortlisted digests.
export async function titleTargets(team:string,kb:string,query:string){
  const q=shortPhrase(query);
  if(!q)return [];
  const records=await sql`SELECT e.article_id,e.remote_id,e.digest,p.title
    FROM knowledge_exports e LEFT JOIN publications p ON p.article_id=e.article_id
    WHERE e.team_id=${team} AND e.kb=${kb} AND e.state='ready' AND e.remote_id IS NOT NULL
    AND (e.article_id LIKE 'arxiv:%' OR e.article_id LIKE 'github:%'
      OR strpos(lower(normalize(p.title,NFKC)),${q.split(" ")[0]!})>0)
    ORDER BY p.published_at DESC NULLS LAST,e.article_id`;
  const titles=new Map<string,string>();
  for(const p of projects){
    titles.set("arxiv:"+p.paper,p.title);
    titles.set("github:"+p.repo,p.repo);
  }
  const shortlist=records.flatMap(row=>{
    const title=fold(titles.get(row.article_id)??row.title??"");
    const at=phraseAt(title,q);
    return at<0?[]:[{row,rank:title===q?0:at===0?1:2}];
  }).sort((a,b)=>a.rank-b.rank).slice(0,12);
  if(!shortlist.length)return [];
  const live=await indexItems(shortlist.map(({row})=>row.article_id));
  return shortlist.filter(({row})=>live.get(row.article_id)?.digest===row.digest)
    .slice(0,6).map(({row})=>String(row.remote_id));
}

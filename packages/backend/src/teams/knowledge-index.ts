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

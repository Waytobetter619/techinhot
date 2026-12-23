// Operator-only. Input: local, already approved arxiv.org/abs snapshots.
// Never called on ingestion. Only literal GitHub links in a paper's abstract
// or author comments qualify. Do not infer pairs from a newsletter rollup.
import {load} from "cheerio";
import {readFile,readdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {citationLinks} from "../../packages/backend/src/sources/references.ts";
import {z} from "zod";
import {fetchPublic} from "../../packages/backend/src/research/project-assessment.ts";

const folder=process.argv[2];
if(!folder)throw Error("Supply the authorized local paper directory");
const result=[];
const output=process.argv[3];
const papers:Record<string,string>={},github:Record<string,{repo:string;sha:string;path:string;text:string}>={};
for(const file of (await readdir(folder)).sort()){
  if(!/^\d{4}\.\d{4,5}\.html$/.test(file))continue;
  const body=await readFile(join(folder,file),"utf8");
  const $=load(body);
  const meta=(key:string)=>$('meta[name="citation_'+key+'"]').attr("content")?.trim()??"";
  const paper=meta("arxiv_id"),title=meta("title");
  const date=meta("date").replaceAll("/","-"),updated=meta("online_date").replaceAll("/","-");
  if(file!==paper+".html"||!title||!z.iso.date().safeParse(date).success||!z.iso.date().safeParse(updated).success)continue;
  const node=$("blockquote.abstract").first().clone();node.find(".descriptor").remove();
  const abstract=node.text().trim().replace(/\s+/g," ");
  const abstractHash=createHash("sha256").update(abstract).digest("hex");
  const links=$("blockquote.abstract a[href],td.comments a[href]").toArray().map(a=>$(a).attr("href")??"")
    .filter(h=>/^https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(h));
  for(const repo of citationLinks(links.join(" ")).repositories){
    if(!/^[a-z0-9-]+\/[a-z0-9_][\w.-]*$/i.test(repo))continue;
    try{
      const sha=execFileSync("git",["-c","credential.helper=","-c","http.followRedirects=false","ls-remote",
        "https://github.com/"+repo+".git","HEAD"],{timeout:16000,encoding:"utf8",env:{PATH:process.env.PATH,
          GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0"},stdio:["ignore","pipe","ignore"]}).split(/\s/)[0];
      if(!/^[a-f0-9]{40}$/.test(sha))continue;
      const pathCandidates=["README.md","README.rst","readme.md","README"];
      for(const readmePath of pathCandidates){
        const text=await fetchPublic("https://raw.githubusercontent.com/"+repo+"/"+sha+"/"+readmePath).catch(()=>"");
        if(text.length<60)continue;
        if(github[paper])throw Error("Multiple repositories, review manually");
        github[paper]={repo,sha,path:readmePath,text};
        papers[paper]=abstract;
        result.push({paper,title,date,updated,repo,sha,snapshot:createHash("sha256").update(body).digest("hex"),abstractHash,
          readmePath,readmeHash:createHash("sha256").update(text).digest("hex")});
        break;
      }
    }catch{console.error("Unavailable",paper,repo);}
  }
}
if(output){
  await writeFile(join(output,"papers.json"),JSON.stringify(papers),{flag:"wx",mode:0o600});
  await writeFile(join(output,"github.json"),JSON.stringify(github),{flag:"wx",mode:0o600});
}
console.log(JSON.stringify(result,null,2));

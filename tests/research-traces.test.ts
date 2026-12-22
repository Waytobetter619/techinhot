import "./setup.ts";
import assert from "node:assert/strict";
import {test,after} from "node:test";
import {closeDb,sql} from "@aihot/backend/db";
import {rssCitations} from "@aihot/backend/sources/references";
import {traceInput,traces,verifyTrace} from "@aihot/backend/research/traces";
import {originalEvidence} from "@aihot/backend/research/radar";

after(closeDb);
const paper="2604.18556",repo="lab/gsq",sha="a".repeat(40);
const at="2026-04-26T00:00:00Z";
const html=`<meta name="citation_title" content="Research"><meta name="citation_arxiv_id" content="${paper}">
<meta name="citation_date" content="2026/04/20"><meta name="citation_online_date" content="2026/04/21">
<a>arXiv:${paper}v2</a><blockquote class="abstract"><a href="https://github.com/Lab/GSQ">Code</a></blockquote>`;
const commit={sha,html_url:"https://github.com/"+repo+"/commit/"+sha,commit:{committer:{date:"2026-04-25T00:00:00Z"},message:"Release\nother"}};
const raw=rssCitations('https://arxiv.org/abs/2604.18556v2 https://arxiv.org/pdf/2604.18556 https://arxiv.org/abs/2604.10001 https://github.com/lab/other https://github.com/Lab/GSQ.git');
async function seed(id:string){
  const url="https://example.org/"+id;
  await sql`INSERT INTO sources(id,name,kind,config) VALUES (${id},'News','rss','{}')`;
  await sql`INSERT INTO articles(id,source_id,identity_key,title,url,raw,published_at,discovered_at,timeline_at)
    VALUES (${id},${id},${id},'Article',${url},${sql.json(raw)},${at},now(),now())`;
  return (await traces({id})).rows[0]!;
}

test("a roundup does not create a Cartesian product; checks bind arXiv, GitHub, edition and publication",async()=>{
  const id="news-roundup",news=await seed(id);
  assert.deepEqual(news.papers,[paper,"2604.10001"]);
  assert.deepEqual(news.chains,[]);
  const input=traceInput.parse({id,paper,repo,digest:news.digest,confirmed:true});
  assert.throws(()=>traceInput.parse({...input,confirmed:false}));
  assert.throws(()=>traceInput.parse({...input,repo:"lab/.."}));
  const calls:string[]=[];
  const read=async(url:string)=>{calls.push(url);return url.includes("arxiv.org")?html:JSON.stringify([commit]);};
  await assert.rejects(verifyTrace({...input,repo:"lab/outside"},"test",read),/未同时/);
  assert.equal(calls.length,0);
  await assert.rejects(verifyTrace({...input,repo:"lab/other"},"test",read),/未明确/);
  assert.deepEqual(calls,["https://arxiv.org/abs/"+paper]);
  await assert.rejects(verifyTrace(input,"test",async()=>html.replace("2026/04/21","2026/04/27")),/晚于/);
  await assert.rejects(verifyTrace(input,"test",async url=>(await read(url)).replace("2026-04-25","2026-04-27")),/时间不匹配/);
  await assert.rejects(verifyTrace(input,"test",async url=>(await read(url)).replace("lab/gsq","lab/other")),/来源/);
  await verifyTrace(input,"test",read);
  await verifyTrace(input,"test",async()=>{throw new Error("should be cached");});
  assert.equal((await sql`SELECT * FROM paper_news_checks WHERE article_id=${id}`).length,1);
  assert.equal((await sql`SELECT * FROM paper_github_alerts`).length,0);
  const chains=(await traces({id})).rows[0]!.chains;
  assert.equal(chains.length,1);
  const chain=chains[0]!;
  assert.equal(chain.gap,1);
  assert.equal(chain.alert,false);
  const links=await originalEvidence(chain.origin,repo);
  assert.deepEqual(links.map(e=>e.reference),[paper+"v2",sha,"News"]);
  assert.deepEqual(await originalEvidence(chain.origin,"lab/other"),[]);
  assert.equal((await traces({id,visible:true})).rows.length,0);
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
    VALUES(${id},'Published title',${id},'news',${news.url},now(),now(),${at},now(),true,true,now()-interval '1 minute')`;
  assert.equal((await traces({id,visible:true})).rows[0]?.chains[0]?.evidence.at(-1)?.title,"Published title");
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  assert.equal((await traces({id,visible:true})).rows.length,0);
  await sql`UPDATE articles SET revision=revision+1 WHERE id=${id}`;
  assert.deepEqual(await originalEvidence(chain.origin,repo),[]);
  await assert.rejects(verifyTrace(input,"test",read),/变更/);
});

test("existing paper alerts only join exact news references, with no external reads",async()=>{
  const id="news-alert";
  await seed(id);
  await sql`INSERT INTO sources(id,name,kind,config) VALUES ('arxiv-sanity','arXiv','external','{}')`;
  await sql`INSERT INTO paper_github_alerts VALUES (${paper},${repo},'Paper','2026-04-20',${sha},'2026-04-22',1,0,4,5,'2026-04-23')`;
  const c=(await traces({id})).rows[0]!.chains;
  assert.equal(c.length,1);assert.equal(c[0]?.commits,4);assert.equal(c[0]?.alert,true);
  await sql`UPDATE sources SET enabled=false WHERE id='arxiv-sanity'`;
  assert.deepEqual((await traces({id})).rows[0]?.chains,[]);
});

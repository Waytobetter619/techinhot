import { eligibleArticle } from "../providers/firecrawl.ts";
import { load } from "cheerio";
import { requireOk } from "../lib/http-fetch.ts";
import type { fetchListing } from "./listing-fetch.ts";
import type { Candidate, SourceRow } from "./types.ts";

const publishers = [
  { id:"rss-mit-news-ai", domain:"news.mit.edu", label:"MIT News",
    feed:"https://news.mit.edu/rss/topic/artificial-intelligence2", terms:' ("artificial intelligence" OR "AI" OR "machine learning")' },
  { id:"rss-the-next-platform", domain:"nextplatform.com", label:"The Next Platform",
    feed:"https://www.nextplatform.com/feed/", terms:"" },
];
type Publisher = typeof publishers[number];
type Hint = { title:string; url:string; date:string };
type Evidence = { original:string; feed?:string; google?:Hint; hn?:Record<string,Hint> };
type Row = { candidate:Candidate; evidence:Evidence };
export type IndexState = { primary:boolean; google:boolean; hn:boolean; matched:number; pending:Hint[] };

const fold = (s:string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const ai = /\b(ai|artificial intelligence|machine learning|deep learning|neural networks?|llms?|language models?|generative ai|computer vision|reinforcement learning)\b/i;

function original(input:string, site:Publisher) {
  const url = URL.parse(input);
  if (!url || url.protocol!=="https:" || url.port || url.username || url.password ||
      url.hostname.replace(/^www\./,"")!==site.domain) return null;
  const path = url.pathname.replace(/\/$/,"");
  if (site.terms ? !/^\/20\d\d\/[\w-]+$/.test(path) :
    !/^\/(?:[\w-]+\/)?20\d\d\/\d\d\/\d\d\/[\w-]+(?:\/\d+)?$/.test(path)) return null;
  // Both publications identify articles by path, independent of attribution parameters.
  return "https://" + (site.terms ? site.domain : "www."+site.domain) + path;
}

function googleStories(xml:string, site:Publisher) {
  const $ = load(xml,{xml:true});
  if (!$("rss > channel").length) throw Error("Invalid news index");
  const result:Hint[]=[];
  $("channel > item").each((_,element)=>{
    const row=$(element);
    const publisher=URL.parse(row.find("source").attr("url")??"");
    const url=URL.parse(row.find("link").text());
    const title=row.find("title").text().trim();
    const time=Date.parse(row.find("pubDate").text());
    if (publisher?.hostname.replace(/^www\./,"")!==site.domain || !title.endsWith(" - "+site.label) ||
        url?.origin!=="https://news.google.com" || url.username || url.password ||
        !url.pathname.startsWith("/rss/articles/") || url.href.length>4096 || title.length>600 ||
        !Number.isFinite(time) || time>Date.now()+3600000) return;
    const clean=title.slice(0,-site.label.length-3).trim();
    if (clean && (!site.terms || ai.test(clean))) result.push({title:clean,url:url.href,date:new Date(time).toISOString()});
  });
  return result.slice(0,100);
}

export async function publisherIndexes(source:Pick<SourceRow,"id"|"config">, primary:()=>Promise<Candidate[]>, read:typeof fetchListing) {
  const site=publishers.find(p=>p.id===source.id && p.feed===source.config.feedUrl);
  if (!site) throw Error("Publisher index requires the original approved feed");
  const google="https://news.google.com/rss/search?q="+encodeURIComponent("site:"+site.domain+site.terms+" when:30d")+"&hl=en-US&gl=US&ceid=US%3Aen";
  const hn="https://hn.algolia.com/api/v1/search_by_date?query="+site.domain+"&restrictSearchableAttributes=url&tags=story&hitsPerPage=50";
  const get=async (url:string)=>requireOk(await read(url,{timeoutMs:15000,redirectPolicy:"same-origin"})).text();
  const [feed,news,stories]=await Promise.allSettled([primary(),get(google).then(xml=>googleStories(xml,site)),
    get(hn).then(text=>{
      const hits=JSON.parse(text)?.hits;
      if (!Array.isArray(hits)) throw Error("Invalid story index");
      return hits.slice(0,50);
    })]);
  const rows=new Map<string,Row>();
  if (feed.status==="fulfilled") for (const c of feed.value) {
    const url=original(c.url,site);
    if (url) rows.set(url,{candidate:{...c,url},evidence:{original:url,feed:site.feed}});
  }
  const state:IndexState={primary:rows.size>0,google:news.status==="fulfilled",hn:stories.status==="fulfilled",matched:0,pending:[]};
  if (stories.status==="fulfilled") for (const hit of stories.value) {
    if (typeof hit?.url!=="string" || typeof hit.title!=="string" || !/^\d{1,18}$/.test(hit.objectID)) continue;
    const url=original(hit.url,site);
    const title=hit.title.trim();
    const time=Date.parse(hit.created_at);
    if (!url || !title || title.length>600 || !Number.isFinite(time) || time>Date.now()+3600000) continue;
    if (!rows.has(url) && (time<Date.now()-30*86400000 || (site.terms && !ai.test(title)))) continue;
    // A submission date is never the publication date. No synthetic article body.
    const row:Row=rows.get(url)??{candidate:{url,title,bodyStatus:"unconfirmed"},evidence:{original:url}};
    (row.evidence.hn??={})[hit.objectID]={title,url:"https://news.ycombinator.com/item?id="+hit.objectID,date:new Date(time).toISOString()};
    rows.set(url,row);
  }
  // A title can attach a discovery to a unique direct URL, never merge different paths.
  // Keep unresolved Google redirects out of articles, alerts and the knowledge base.
  if (news.status==="fulfilled") for (const hint of news.value) {
    const key=fold(hint.title);
    const matches=[...rows.values()].filter(r=>fold(r.candidate.title)===key);
    if (key.length<12 || matches.length!==1) {state.pending.push(hint); continue;}
    if (!matches[0]!.evidence.google) {
      matches[0]!.evidence.google=hint;
      state.matched++;
    }
  }
  const candidates:Candidate[]=[];
  for (const {candidate:c,evidence:e} of rows.values()) {
    // An uncorroborated reader-submitted headline is not a publisher statement.
    if (!e.feed && !e.google) continue;
    if (!e.feed && e.google) c.title=e.google.title;
    // Indexed titles normally skip extraction. Only approved public URLs can use the renderer.
    if(!e.feed&&c.bodyStatus==="unconfirmed"&&eligibleArticle(c.url))c.bodyStatus="pending";
    c.raw={...(c.raw as object),publisherEvidence:e};
    candidates.push(c);
  }
  if (!candidates.length) throw Error("No verified publisher URLs from feed or indexes");
  return {candidates,state};
}

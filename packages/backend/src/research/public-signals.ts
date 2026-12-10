import { load } from "cheerio";
import { z } from "zod";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { videoCaptions } from "./youtube.ts";
import { webAddress, type ChannelResult, type Evidence } from "./techin.ts";

async function readJson(url: URL) {
  return JSON.parse(requireOk(await guardedFetch(url.href, { maxBytes: 2_000_000, timeoutMs: 12000, maxRedirects: 0 })).text()) as unknown;
}

export const repoPattern = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i;

export async function pullRequests(repo: string, start: Date, end: Date, read = readJson): Promise<Evidence[]> {
  if (!repoPattern.test(repo)) throw new Error("无效的 GitHub 仓库");
  const window = start.toISOString().slice(0,19) + "Z.." + end.toISOString().slice(0,19) + "Z";
  return Promise.all(["created", "merged"].map(async field => {
    const query = "repo:" + repo + " is:pr " + field + ":" + window;
    const url = new URL("https://api.github.com/search/issues");
    url.search = new URLSearchParams({ q: query, per_page: "1" }).toString();
    const data = z.object({ total_count: z.number().int().nonnegative(), incomplete_results: z.literal(false) }).parse(await read(url));
    const count = data.total_count;
    const label = field === "created" ? "新建" : "合并";
    return { channel: "GitHub PR", at: end.toISOString(), title: repo + " 近 30 天" + label + " " + count + " 个 PR（日均 " + (count / 30).toFixed(2) + "）",
      reference: query, url: "https://github.com/pulls?" + new URLSearchParams({ q: query }) };
  }));
}

export async function discussions(topic: string, start: Date, end: Date, read = readJson): Promise<Evidence[]> {
  const url = new URL("https://hn.algolia.com/api/v1/search");
  url.search = new URLSearchParams({ query: topic, tags: "story", hitsPerPage: "20",
    numericFilters: "created_at_i>=" + Math.ceil(+start/1000) + ",created_at_i<=" + Math.floor(+end/1000) }).toString();
  const data = z.object({ hits: z.array(z.object({ objectID: z.string().regex(/^\d+$/), title: z.string(), created_at: z.string(), points:z.number().nullable(),num_comments:z.number().nullable().optional() })) }).parse(await read(url));
  return data.hits.filter(hit => Date.parse(hit.created_at) >= +start && Date.parse(hit.created_at) <= +end).map(hit => ({
    channel: "Hacker News", title: hit.title, at: hit.created_at, reference: [hit.points==null?null:hit.points+" points",hit.num_comments==null?null:hit.num_comments+" 条评论"].filter(Boolean).join(" · ") || hit.objectID,
    engagement:hit.points==null || hit.num_comments==null ? undefined : Math.max(0,Math.min(100,Math.round((hit.points+2*hit.num_comments)/5))), url: "https://news.ycombinator.com/item?id=" + hit.objectID,
  }));
}

export async function markets(topic: string, start: Date, end: Date, read = readJson): Promise<Evidence[]> {
  const url = new URL("https://gamma-api.polymarket.com/public-search");
  url.search = new URLSearchParams({ q: topic, limit_per_type: "10" }).toString();
  const market = z.object({ question: z.string(), outcomes: z.string(), outcomePrices: z.string(), updatedAt:z.string(),volumeNum:z.number().nonnegative().nullish() });
  const data = z.object({ events: z.array(z.object({ slug: z.string(), markets: z.array(z.unknown()).nullish() })).nullish() }).parse(await read(url));
  const evidence: Evidence[] = [];
  for (const event of data.events ?? []) {
    for (const raw of event.markets ?? []) {
      const parsed=market.safeParse(raw);
      if (!parsed.success) continue;
      const item=parsed.data;
      if (!(Date.parse(item.updatedAt) >= +start && Date.parse(item.updatedAt) <= +end)) continue;
      let labels:string[],prices:(number|string)[];
      try {
        labels=z.array(z.string()).parse(JSON.parse(item.outcomes));
        prices=z.array(z.union([z.number(),z.string().trim().min(1)])).parse(JSON.parse(item.outcomePrices));
      } catch {continue;}
      const yes = labels.findIndex(label => label.toLowerCase() === "yes");
      const probability = Number(prices[yes]);
      if (yes < 0 || prices.length !== labels.length || !Number.isFinite(probability) || probability < 0 || probability > 1) continue;
      evidence.push({ channel: "Polymarket", title: item.question, at: item.updatedAt, reference: "Yes 市场报价 " + (100 * probability).toFixed(1) + "%"+(item.volumeNum==null?"":" · 累计成交量 "+item.volumeNum),
        engagement:item.volumeNum==null?undefined:Math.min(100,Math.round(15*Math.log10(item.volumeNum+1))),
        url: webAddress("https://polymarket.com/event/" + encodeURIComponent(event.slug)) });
    }
  }
  return evidence.slice(0, 30);
}

export async function activeRepositories(topic:string,start:Date,end:Date,read=readJson):Promise<Evidence[]> {
  const url=new URL("https://api.github.com/search/repositories");
  const phrase=topic.replace(/["\\]/g," ").trim();
  if (!phrase) return [];
  url.search=new URLSearchParams({q:'"'+phrase+'" pushed:'+start.toISOString().slice(0,10)+".."+end.toISOString().slice(0,10),
    sort:"stars",order:"desc",per_page:"12"}).toString();
  const data=z.object({incomplete_results:z.literal(false),items:z.array(z.object({full_name:z.string().regex(repoPattern),
    pushed_at:z.string(),stargazers_count:z.number().int().nonnegative(),description:z.string().nullable()}))}).parse(await read(url));
  return data.items.filter(r=>Date.parse(r.pushed_at)>=+start && Date.parse(r.pushed_at)<=+end).map(r=>({channel:"GitHub 项目",title:r.full_name+(r.description?" · "+r.description:""),
    at:r.pushed_at,reference:"累计 "+r.stargazers_count+" Stars",engagement:Math.min(100,Math.round(22*Math.log10(r.stargazers_count+10))),url:"https://github.com/"+r.full_name}));
}

export function paperResults(xml:string,start:Date,end:Date):Evidence[] {
  const $=load(xml,{xmlMode:true});
  if ($.root().children().first()[0]?.tagName!=="feed") throw new Error("arXiv 未返回 Atom");
  return $("entry").toArray().flatMap(entry=>{
    const node=$(entry),raw=node.children("id").text().trim(),url=URL.parse(raw);
    if (url?.hostname==="arxiv.org" && url.pathname.startsWith("/api/errors")) throw new Error("arXiv 查询失败");
    const title=node.children("title").text().trim().replace(/\s+/g," "),at=node.children("published").text().trim();
    if (!title || !url || url.hostname!=="arxiv.org" || !url.pathname.startsWith("/abs/") || !(Date.parse(at)>=+start && Date.parse(at)<=+end)) return [];
    return [{channel:"arXiv 检索",title,at,reference:url.pathname.slice(5),url:"https://arxiv.org"+url.pathname}];
  });
}

async function recentPapers(topic:string,start:Date,end:Date) {
  const stamp=(d:Date)=>d.toISOString().slice(0,16).replace(/[-:T]/g,"");
  const url=new URL("https://export.arxiv.org/api/query");
  url.search=new URLSearchParams({search_query:'all:"'+topic.replace(/["\\]/g," ")+'" AND submittedDate:['+stamp(start)+" TO "+stamp(end)+"]",
    sortBy:"submittedDate",sortOrder:"descending",max_results:"12"}).toString();
  return paperResults(requireOk(await guardedFetch(url.href,{maxRedirects:0,timeoutMs:15000,maxBytes:1_000_000})).text(),start,end);
}

export async function publicSignals(topic: string, repo: string | undefined, start: Date, end: Date): Promise<ChannelResult[]> {
  const tasks: [string, () => Promise<Evidence[]>][] = [["Hacker News", () => discussions(topic,start,end)], ["Polymarket", () => markets(topic,start,end)],
    ["GitHub 项目",()=>activeRepositories(topic,start,end)],["arXiv 检索",()=>recentPapers(topic,start,end)]];
  if (repo) tasks.push(["GitHub PR", () => pullRequests(repo,start,end)]);
  return Promise.all([...tasks.map(async ([channel, run]): Promise<ChannelResult> => {
    try {
      const evidence=await run();
      const caps:Record<string,number>={"Hacker News":20,"GitHub 项目":12,"arXiv 检索":12,"Polymarket":30};
      return {channel,status:evidence.length>=(caps[channel]??Infinity)?"limited":"ok",evidence};
    }
    catch { return { channel, status: "unavailable", evidence: [] }; }
  }), videoCaptions(topic,start,end)]);
}

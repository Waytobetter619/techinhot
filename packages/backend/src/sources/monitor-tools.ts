import { load } from "cheerio";
import { z } from "zod";
import { requireOk,guardedFetch } from "../lib/http-fetch.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { feedEntries,platformRoute,readListing,type ExtractRule } from "./probe-gateway.ts";
import { renderAllowed,renderedListing } from "./rendered-listing.ts";

export type Page=Awaited<ReturnType<typeof readListing>>;
export type Item={title:string;url:string;published:string|null;excerpt:string};
export type Method="feed"|"list"|"page"|"json";
export type Transport="web"|"render"|"rsshub";
export type Recipe={target:string;mode:Method;transport?:Transport;rule?:ExtractRule};
const clean=(s:string)=>s.replace(/\s+/g," ").trim();

function readable(html:string){
  const $=load(html);
  $("script,style,svg,iframe,form,nav,footer,template,noscript,aside,[hidden],[role=navigation],.advertisement,.share-buttons,.cookie-banner,.newsletter-signup").remove();
  $("body > header").remove();
  $("br").replaceWith(" ");
  $("p,li,h1,h2,h3,section").append(" ");
  return $;
}

function listItems(page:Page,rule?:ExtractRule) {
  const $=readable(page.html),items:Item[]=[];
  const rows = $(rule?.itemSelector ?? "article, main li, .news-list li, h2, h3");
  for (const el of rows.toArray()) {
    const row = $(el);
    const get = (s: string) => row.is(s) ? row : row.find(s).first();
    const link = get(rule?.linkSelector ?? "a[href]");
    const href = link.attr("href");
    const u = href && URL.parse(href,page.url);
    if (!u || u.origin !== new URL(page.url).origin || u.username || u.password || u.pathname === new URL(page.url).pathname && u.search === new URL(page.url).search) continue;
    const title = clean(rule ? get(rule.titleSelector).text() : link.text());
    const time = get(rule?.publishedAtSelector ?? "time");
    const date = Date.parse(time.attr("datetime") || time.text());
    if (title.length >= 4) items.push({ title:title.slice(0,500),url:u.href,
      published:Number.isFinite(date) ? new Date(date).toISOString() : null,
      excerpt: clean(row.find("p").first().text()).slice(0,1500) });
  }

  return items;
}

function pageText(page:Page) {
  const $=readable(page.html);
  const title=clean($("h1").first().text()||$("title").first().text())||new URL(page.url).hostname;
  const body=$("article").length===1?$("article"):$("main").first();
  const excerpt=clean(body.text()||$("body").text()).slice(0,1500);
  return excerpt.length>=20?[{title:title.slice(0,500),url:page.url,excerpt,published:null}]:[];
}

const jsonEntry=z.object({url:z.string(),title:z.string().optional(),content_text:z.string().optional(),
  summary:z.string().optional(),content_html:z.string().optional(),date_published:z.string().optional()});
function jsonItems(page:Page) {
  const result=z.object({items:z.array(z.unknown())}).parse(JSON.parse(page.html));
  return result.items.flatMap(raw=>{
    const row=jsonEntry.safeParse(raw).data;
    if(!row)return [];
    const date=Date.parse(row.date_published??"");
    const excerpt=clean(row.summary||row.content_text||readable(row.content_html??"")("body").text()).slice(0,1500);
    return [{title:clean(row.title||excerpt).slice(0,500),excerpt,url:row.url,
      published:Number.isFinite(date)?new Date(date).toISOString():null}];
  });
}

// Trial and recurring collection execute the same bounded readers. Models can
// recommend a method, never a URL, authentication mechanism or network origin.
export const collectors={
  feed:{label:"订阅与站点地图",parse:(page:Page)=>feedEntries(page.html,page.url)?.samples??[]},
  json:{label:"JSON 订阅",parse:jsonItems},
  list:{label:"文章列表",parse:listItems},
  page:{label:"页面正文变化",parse:pageText}
} satisfies Record<Method,{label:string;parse:(page:Page,rule?:ExtractRule)=>Item[]}>;

export function collectItems(page:Page,plan:Pick<Recipe,"mode"|"rule">) {
  const unique=new Map<string,Item>();
  for(const item of collectors[plan.mode].parse(page,plan.rule)){
    const u=URL.parse(item.url);
    if(!item.title||!u||!/^https?:$/.test(u.protocol)||u.username||u.password||item.url.length>4096)continue;
    const key=identityKeyForUrl(item.url);
    if(key&&!unique.has(key))unique.set(key,item);
  }
  return [...unique.values()];
}

export function canUseHub(target:string) {
  return !!process.env.RSSHUB_INTERNAL_URL && platformRoute(target)?.channelType==="rsshub";
}

export async function fetchPage(target:string,transport:Transport="web",read=readListing):Promise<Page>{
  if(transport==="render"){
    if(!renderAllowed(target))throw new Error("未开通此网站的动态读取");
    return {url:target,html:await renderedListing(target)};
  }
  if(transport==="rsshub"){
    const route=platformRoute(target);
    if(!canUseHub(target)||!route||!("feedUrl" in route)||!route.feedUrl)throw new Error("平台暂不可用");
    // Re-derive the fixed operator route. No internal URL in a personal plan.
    const r=requireOk(await guardedFetch(route.feedUrl,{privateFeedHost:true,maxRedirects:0,timeoutMs:10000,maxBytes:2_000_000}));
    return {url:target,html:r.text()};
  }
  return read(target);
}

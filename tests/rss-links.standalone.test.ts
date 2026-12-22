// Atom entry publication and update times stay separate; link bases follow the fetched document URL,
// for RSS items too (Baidu's ERNIE blog feed gives site-relative item links).
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { config } from "@aihot/backend/config";
import { fetchRss } from "@aihot/backend/sources/rss";

const entry = (links: string, base = "") => `<entry${base}><id>urn:test:entry</id><title>Research update</title><updated>2026-10-01T00:00:00Z</updated>${links}</entry>`;
const feed = (entries: string, base = "") => `<feed xmlns="http://www.w3.org/2005/Atom"${base}><id>urn:test:feed</id><title>News</title><updated>2026-10-01T00:00:00Z</updated><author><name>Publisher</name></author>${entries}</feed>`;
const pages: Record<string, string> = {
  "/feed-base": feed(entry('<link href="article-1"/>'), ' xml:base="https://publisher.example/news/"'),
  "/entry-base": feed(entry('<link href="article-1"/>', ' xml:base="https://publisher.example/stories/"'), ' xml:base="https://feed.example/"'),
  "/link-base": feed(entry('<link xml:base="https://publisher.example/articles/" href="article-1"/>')),
  "/news/inherited.xml": feed(entry('<link xml:base="../articles/" href="article-1"/>', ' xml:base="stories/"'), ' xml:base="../publisher/"'),
  "/news/feed.xml": feed(entry('<link href="article-1"/>')),
  "/absolute": feed(entry('<link rel="self" href="entry.xml"/><link rel="alternate" href="https://publisher.example/article-1"/>'), ' xml:base="https://feed.example/"'),
  "/fallback": feed(entry('<link rel="related" href="article-1"/>')),
  "/missing": feed(entry("") + entry('<link rel="alternate"/>')),
  "/dates": feed(entry('<link href="undated"/>') + entry('<link href="published"/><published>2020-02-15T00:00:00Z</published>') + entry('<link href="invalid"/><published>unknown</published>')),
  "/rss/feed.xml": `<rss version="2.0"><channel><title>Blog</title><item><title>Release notes</title><link>/blog/zh/posts/release/</link></item><item><title>Elsewhere</title><link>https://publisher.example/post</link></item></channel></rss>`,
  "/fragments": feed(entry('<link href="notes#first"/>') + entry('<link href="notes#second"/>'), ' xml:base="https://publisher.example/"'),
};
const server = http.createServer((req, res) => {
  if (req.url === "/old/feed.xml" || req.url === "/old/rss.xml") {
    res.writeHead(302, { location: req.url === "/old/rss.xml" ? "/rss/feed.xml" : "/news/feed.xml" });
    return res.end();
  }
  res.setHeader("content-type", "application/atom+xml");
  res.end(pages[req.url!] ?? "");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const previousPrivateFetch = config.allowPrivateNetworkFetch;
config.allowPrivateNetworkFetch = true;
after(async () => {
  config.allowPrivateNetworkFetch = previousPrivateFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function read(path: string) {
  return (await fetchRss({ config: { feedUrl: root + path }, participation_mode: "editorial" } as never)).candidates;
}

test("Atom article links honor absolute xml:base on feed, entry and link", async () => {
  for (const [path, expected] of [
    ["/feed-base", "https://publisher.example/news/article-1"],
    ["/entry-base", "https://publisher.example/stories/article-1"],
    ["/link-base", "https://publisher.example/articles/article-1"],
  ]) assert.equal((await read(path!))[0]!.url, expected);
});

test("relative xml:base values compose through feed, entry and link", async () => {
  assert.equal((await read("/news/inherited.xml"))[0]!.url, root + "/publisher/articles/article-1");
});

test("relative Atom links use the final document URL after redirects", async () => {
  assert.equal((await read("/old/feed.xml"))[0]!.url, root + "/news/article-1");
});

test("relative RSS item links resolve against the final document URL; absolute ones are kept", async () => {
  assert.deepEqual((await read("/old/rss.xml")).map((item) => item.url), [root + "/blog/zh/posts/release/", "https://publisher.example/post"]);
});

test("absolute alternate links and the first-link fallback keep working", async () => {
  assert.equal((await read("/absolute"))[0]!.url, "https://publisher.example/article-1");
  assert.equal((await read("/fallback"))[0]!.url, root + "/article-1");
  assert.deepEqual(await read("/missing"), []);
});

test("resolved Atom article URLs keep their fragments, which sources of page sections use as identity", async () => {
  const items = await read("/fragments");
  assert.deepEqual(items.map((item) => item.url), ["https://publisher.example/notes#first", "https://publisher.example/notes#second"]);
});

// An edited Atom entry may have no publication time. Using updated can admit an old post as news.
test("Atom update time never substitutes for missing or malformed publication time", async () => {
  const [unknown, published, invalid] = await read("/dates");
  assert.equal(unknown!.publishedAt, null);
  assert.equal(invalid!.publishedAt, null);
  assert.equal(published!.publishedAt?.toISOString(), "2020-02-15T00:00:00.000Z");
  for (const item of [unknown, published, invalid]) {
    assert.equal(item!.sourceUpdatedAt?.toISOString(), "2026-10-01T00:00:00.000Z");
  }
});

test("Latent Space classifies entries and extracts distinct paper and repository leads only", async () => {
  pages["/latent"] = `<rss><channel><item><link>https://latent.space/p/ainews-daily/</link>
    <title>Daily</title><content:encoded><![CDATA[
    <code>arxiv.org/abs/2612.29384</code> https://arxiv.org/pdf/2612.29384v3.pdf
    <a href="https://github.com/Org/Repo/pull/2">PR</a> https://github.com/org/repo.git
    https://github.com/topics/paper https://badgithub.com/bad/repo https://notarxiv.org/abs/2612.12345
    ]]></content:encoded></item>
    <item><link>https://latent.space/p/interview/</link><guid>urn:latent-space:post:pod_ep_abc</guid><title>Podcast</title></item>
    <item><link>https://latent.space/p/test/</link><title>Article</title></item></channel></rss>`;
  const {candidates} = await fetchRss({id:"rss-latent-space",config:{feedUrl:root+"/latent"},participation_mode:"editorial"} as never);
  assert.deepEqual(candidates.map(c=>c.categories),[["latent:news"],["latent:podcast"],["latent:article"]]);
  assert.deepEqual(candidates.map(c=>(c.raw as {latent:unknown}).latent),[
    {section:"news",papers:["2612.29384"],repositories:["org/repo"]},
    {section:"podcast",papers:[],repositories:[]},{section:"article",papers:[],repositories:[]},
  ]);
  assert.deepEqual((await read("/latent"))[0]!.raw,{guid:null,citations:{papers:["2612.29384"],repositories:["org/repo"]}});
});


test("Latent Space supplements a 304 main feed and keeps the last working AI News cursor on failure", async () => {
  const source={id:"rss-latent-space",config:{feedUrl:"https://www.latent.space/feed"},participation_mode:"editorial"};
  let unavailable=false;
  const read:Parameters<typeof fetchRss>[2]=async (url,opts)=>{
    const news=url.endsWith("/news.xml");
    if (news && unavailable) throw new Error("News offline");
    const tag=new Headers(opts?.headers).get("if-none-match");
    if (tag) assert.equal(tag,news?"news":"main");
    const body=Buffer.from(`<rss><channel><item><link>https://latent.space/p/${news?"ainews-daily":"test"}/</link><title>Title</title></item></channel></rss>`);
    return {status:!news && tag?304:200,url,body,headers:new Headers({etag:news?"news":"main"}),truncated:false,text:()=>body.toString()};
  };
  const first=await fetchRss(source as never,{},read);
  assert.equal(first.candidates.length,2);
  const next={...source,cursor:{rss:first.validator}} as never;
  const second=await fetchRss(next,{},read);
  assert.equal(second.notModified,false);
  assert.equal(second.candidates.length,1);
  unavailable=true;
  const third=await fetchRss(next,{},read);
  assert.equal(third.newsUnavailable,true);
  assert.equal(third.validator.news?.etag,"news");
  assert.equal((await fetchRss(next,{force:true},read)).candidates.length,1);
});

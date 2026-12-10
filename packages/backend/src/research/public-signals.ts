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
  const data = z.object({ hits: z.array(z.object({ objectID: z.string().regex(/^\d+$/), title: z.string(), created_at: z.string(), points: z.number().nullable() })) }).parse(await read(url));
  return data.hits.filter(hit => Date.parse(hit.created_at) >= +start && Date.parse(hit.created_at) <= +end).map(hit => ({
    channel: "Hacker News", title: hit.title, at: hit.created_at, reference: (hit.points ?? 0) + " points", url: "https://news.ycombinator.com/item?id=" + hit.objectID,
  }));
}

export async function markets(topic: string, start: Date, end: Date, read = readJson): Promise<Evidence[]> {
  const url = new URL("https://gamma-api.polymarket.com/public-search");
  url.search = new URLSearchParams({ q: topic, limit_per_type: "10" }).toString();
  const market = z.object({ question: z.string(), outcomes: z.string(), outcomePrices: z.string(), updatedAt: z.string() });
  const data = z.object({ events: z.array(z.object({ slug: z.string(), markets: z.array(market).optional() })).nullish() }).parse(await read(url));
  const evidence: Evidence[] = [];
  for (const event of data.events ?? []) {
    for (const item of event.markets ?? []) {
      if (!(Date.parse(item.updatedAt) >= +start && Date.parse(item.updatedAt) <= +end)) continue;
      const labels = z.array(z.string()).parse(JSON.parse(item.outcomes));
      const prices = z.array(z.union([z.number(),z.string().min(1)])).parse(JSON.parse(item.outcomePrices));
      const yes = labels.findIndex(label => label.toLowerCase() === "yes");
      const probability = Number(prices[yes]);
      if (yes < 0 || prices.length !== labels.length || !Number.isFinite(probability) || probability < 0 || probability > 1) continue;
      evidence.push({ channel: "Polymarket", title: item.question, at: item.updatedAt, reference: "Yes 市场报价 " + (100 * probability).toFixed(1) + "%",
        url: webAddress("https://polymarket.com/event/" + encodeURIComponent(event.slug)) });
    }
  }
  return evidence.slice(0, 30);
}

export async function publicSignals(topic: string, repo: string | undefined, start: Date, end: Date): Promise<ChannelResult[]> {
  const tasks: [string, () => Promise<Evidence[]>][] = [["Hacker News", () => discussions(topic,start,end)], ["Polymarket", () => markets(topic,start,end)]];
  if (repo) tasks.push(["GitHub PR", () => pullRequests(repo,start,end)]);
  return Promise.all([...tasks.map(async ([channel, run]): Promise<ChannelResult> => {
    try { return { channel, status: "ok", evidence: await run() }; }
    catch { return { channel, status: "unavailable", evidence: [] }; }
  }), videoCaptions(topic,start,end)]);
}

import { load } from "cheerio";
import { sql } from "../db.ts";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { webAddress, type ChannelResult } from "./techin.ts";

type Opening = { url:string; title:string };

export function careerPage(html:string, origin:string) {
  const $ = load(html);
  for (const el of $("a[href]").toArray()) {
    const a = $(el);
    if (!/careers?|join us|work with us|招聘|加入我们/i.test(a.text().trim())) continue;
    const link = URL.parse(a.attr("href")!,origin);
    if (!link || !webAddress(link.href)) continue;
    if (link.origin === new URL(origin).origin || /^(?:job-boards|boards)\.greenhouse\.io$|^jobs\.lever\.co$/.test(link.hostname)) return link.href;
  }
  return null;
}

// Use explicit JobPosting structured data and official ATS vacancy links. A generic careers page is not a vacancy.
export function jobPostings(html:string, base:string): Opening[] {
  const $ = load(html), jobs = new Map<string,Opening>();
  const record = (label:unknown,href:unknown) => {
    if (typeof href !== "string" || typeof label !== "string" || label.trim().length < 2) return;
    const url = URL.parse(href,base);
    if (!url || !webAddress(url.href) || url.href === base) return;
    if (url.origin !== new URL(base).origin && !/^(?:job-boards|boards)\.greenhouse\.io$|^jobs\.lever\.co$/.test(url.hostname)) return;
    url.hash=""; jobs.set(url.href,{url:url.href,title:label.trim().slice(0,250)});
  };
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(el).text());
      const nodes = Array.isArray(data) ? data : data?.["@graph"] ?? [data];
      if (Array.isArray(nodes)) for (const n of nodes) if (n?.["@type"] === "JobPosting") record(n.title,n.url);
    } catch { /* Not a JobPosting document. */ }
  }
  for (const a of $("a[href]").toArray()) {
    const href = $(a).attr("href")!;
    const url = URL.parse(href,base);
    if (url && (/^(job-boards|boards)\.greenhouse\.io$/.test(url.hostname) && /\/jobs\/\d+\/?$/.test(url.pathname)
      || url.hostname === "jobs.lever.co" && /^\/[^/]+\/[a-f0-9-]{36}\/?$/i.test(url.pathname))) record($(a).text(),url.href);
  }
  return [...jobs.values()];
}

export async function observeCareers(website:string, now:Date): Promise<ChannelResult> {
  const channel="官网招聘";
  const unavailable:ChannelResult={channel,status:"unavailable",evidence:[]};
  try {
    const page = async (url:string) => requireOk(await guardedFetch(url,{maxBytes:2_000_000,timeoutMs:12000,redirectPolicy:"same-origin"}));
    const homepage = await page(website);
    const board = careerPage(homepage.text(),homepage.url);
    if (!board) return unavailable;
    const listing = await page(board);
    const jobs = jobPostings(listing.text(),listing.url);
    if (!jobs.length) return unavailable;
    const evidence = await sql.begin(async tx => {
      const first = await tx`INSERT INTO career_snapshots(board_url,checked_at,jobs) VALUES(${board},${now},${JSON.stringify(jobs)}::text::jsonb)
        ON CONFLICT DO NOTHING RETURNING board_url`;
      const [last] = await tx`SELECT checked_at,jobs FROM career_snapshots WHERE board_url=${board} FOR UPDATE`;
      if (!first.length && last.checked_at < now) {
        const prior = new Set((last.jobs as Opening[]).map(j=>j.url));
        for (const job of jobs.filter(j=>!prior.has(j.url))) await tx`INSERT INTO career_openings(board_url,job_url,title,first_seen)
          VALUES(${board},${job.url},${job.title},${now}) ON CONFLICT DO NOTHING`;
        await tx`UPDATE career_snapshots SET checked_at=${now},jobs=${JSON.stringify(jobs)}::text::jsonb WHERE board_url=${board}`;
      }
      return tx`SELECT job_url,title,first_seen FROM career_openings WHERE board_url=${board}
        AND first_seen BETWEEN ${new Date(+now-30*86400000)} AND ${now} ORDER BY first_seen DESC, job_url LIMIT 100`;
    });
    return {channel,status:"ok",evidence:evidence.map(r=>({channel,title:r.title,url:r.job_url,at:r.first_seen.toISOString(),reference:"官网首次观察到新增岗位"}))};
  } catch {return unavailable;}
}

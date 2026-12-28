import { load } from "cheerio";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { escapeXml } from "../lib/text.ts";

// Only an entry from the same official releases feed can select a repository.
export function releaseRepo(url: string, feed: unknown) {
  if (typeof feed !== "string") return null;
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\.atom$/.exec(feed)?.[1];
  if (!repo || repo.split("/").some(p => p === "." || p === "..")) return null;
  const prefix = "https://github.com/" + repo + "/releases/tag/";
  return url.startsWith(prefix) && new URL(url).href === url && /^[^/?#]+(?:\/[^/?#]+)*$/.test(url.slice(prefix.length)) ? repo : null;
}

export async function releaseBody(url: string, feed: unknown, read = guardedFetch) {
  const repo = releaseRepo(url, feed);
  if (!repo) return null;
  const page = requireOk(await read(url, { timeoutMs: 20000, redirectPolicy: "same-origin" }));
  if (page.url !== url || !/text\/html/i.test(page.headers.get("content-type") ?? "")) return null;
  const $ = load(page.text());
  const notes = $('.Box-body [data-test-selector="body-content"]');
  let text: string;
  let kind: "release-notes" | "tag-commit";
  let commit: string | undefined;
  if (notes.length === 1) {
    // A complete release note can be shorter than an ordinary article's minimum.
    notes.find("script,style,button,svg").remove();
    notes.find("p,li,br,h1,h2,h3,h4,pre").after("\n");
    text = notes.text().trim().replace(/\n{3,}/g, "\n\n");
    kind = "release-notes";
  } else {
    const tag = $(".release-main-section .release-header");
    if (notes.length || tag.length !== 1 || !/tagged\s+this/i.test(tag.text())) return null;
    const prefix = "/" + repo + "/commit/";
    const commits = new Set(tag.find("a[href]").toArray().map(a => $(a).attr("href")!)
      .filter(h => h.startsWith(prefix)).map(h => h.slice(prefix.length)).filter(h => /^[0-9a-f]{40}$/.test(h)));
    if (commits.size !== 1) return null;
    const [sha] = commits;
    const api = "https://api.github.com/repos/" + repo + "/commits/" + sha + "?per_page=1";
    const reply = requireOk(await read(api, { headers: { accept: "application/vnd.github+json" },
      timeoutMs: 20000, redirectPolicy: "same-origin", maxBytes: 4 * 1024 * 1024 }));
    const record = JSON.parse(reply.text());
    if (reply.url !== api || record?.sha !== sha || typeof record.commit?.message !== "string") return null;
    const message = record.commit.message.trim();
    if (!message) return null;
    commit = "https://github.com" + prefix + sha;
    text = "GitHub 标签对应的提交说明 · " + repo + "\n" + commit + "\n\n" + message;
    kind = "tag-commit";
  }
  if (!text || text.includes("\0") || text.length > 170000) return null;
  return { text, html: "<pre>" + escapeXml(text) + "</pre>", images: [], via: "text" as const,
    evidence: { kind, release: url, commit } };
}

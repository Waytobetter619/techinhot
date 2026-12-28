// Match an explicit paper reference to independently observed activity on the default branch.
import type { EngineHooks } from "@aihot/backend/modules";
import { sql } from "@aihot/backend/db";
import { guardedFetch, requireOk, HttpStatusError } from "@aihot/backend/lib/http-fetch";

import { techinTimeline } from "@aihot/backend/research/techin";
import { alertFingerprint, officialActivity, type Activity } from "./official.ts";
import { patentActivity, patentProjects, type PatentWindow } from "./patents.ts";

const DAY = 86_400_000;
type Paper = { id: string; title: string; at: Date; backfill: boolean };
type Commit = { sha: string; at: Date };
type Snapshot = { commits: Commit[]; complete: boolean };
const githubLink = /https?:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+/gi;

function repositories(text: string, links: unknown) {
  const repos = new Set<string>();
  const references = text.match(githubLink) ?? [];
  const supplied = Array.isArray(links) ? links.filter(link => typeof link === "string") : [];
  for (const link of [...references, ...supplied]) {
    let url: URL;
    try { url = new URL(link); } catch { continue; }
    if (url.hostname !== "github.com" || url.port || url.username || url.password || !["http:", "https:"].includes(url.protocol)) continue;
    const path = url.pathname.match(/^\/([a-z0-9-]{1,39})\/([a-z0-9._-]{1,100})(?:\/|$)/i);
    if (!path) continue;
    const repo = path[2]!.replace(/\.+$/, "").replace(/\.git$/i, "");
    if (repo && repo !== "." && repo !== "..") repos.add((path[1] + "/" + repo).toLowerCase());
  }
  return repos;
}

const paperUrl = /^https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5})(?:v\d+)?\/?$/i;

export const recordPaperMention: EngineHooks["feederItem"] = async item => {
  if (item.sourceId !== "arxiv-sanity" || !item.publishedAt || !paperUrl.test(item.url)) return;
  const raw = item.raw?.arxiv as { code?: unknown } | null;
  const repos = [...repositories(item.body, raw?.code)];
  await sql`INSERT INTO paper_github_mentions (article_id,paper_url,paper_title,published_at,backfill,repos)
    VALUES (${item.articleId},${item.url},${item.title},${item.publishedAt},${item.backfill},${repos})
    ON CONFLICT (article_id) DO UPDATE SET paper_title=excluded.paper_title,repos=excluded.repos
    WHERE (paper_github_mentions.paper_title,paper_github_mentions.repos) IS DISTINCT FROM (excluded.paper_title,excluded.repos)`;
};

export async function linkedPapers(now: Date) {
  const start = new Date(+now - 35 * DAY);
  const rows = await sql<{ url: string; title: string; published_at: Date; backfill: boolean; body_text: string | null; links: unknown; repos: string[] | null }[]>`
    SELECT paper_url AS url,paper_title AS title,m.published_at,m.backfill,NULL AS body_text,NULL::jsonb AS links,m.repos
    FROM paper_github_mentions m JOIN sources s ON s.id='arxiv-sanity' AND s.enabled
    WHERE m.published_at > ${start} AND m.published_at <= ${now}
    UNION ALL
    SELECT url, title, published_at, backfill, concat_ws(' ',body_text,excerpt) AS body_text,
      CASE WHEN source_id='arxiv-sanity' THEN raw->'arxiv'->'code'
        ELSE to_jsonb(ARRAY(SELECT m[1] FROM regexp_matches(body_html,
          'href=["''](https://github[.]com/[a-z0-9-]+/[a-z0-9._-]+/?)["'']','gi') m)) END AS links, NULL::text[] AS repos
    FROM articles JOIN sources ON sources.id=articles.source_id
    WHERE (source_id='arxiv-sanity' OR (source_id LIKE 'rss-arxiv-%' AND sources.kind='rss'
        AND sources.participation_mode='editorial' AND EXISTS (
          SELECT FROM publications p WHERE p.article_id=articles.id AND p.visibility='public'
            AND p.eligible AND (NOT p.selected OR p.visible_after<=${now}))))
      AND sources.enabled AND published_at > ${start}
      AND published_at <= ${now} AND NOT EXISTS (SELECT 1 FROM paper_github_mentions m WHERE m.article_id=articles.id)`;
  const byRepo = new Map<string, Map<string, Paper>>();
  for (const row of rows) {
    const match = row.url.match(paperUrl);
    if (!match) continue;
    const id = match[1]!;
    for (const repo of row.repos ?? repositories(row.body_text ?? "", row.links)) {
      const papers = byRepo.get(repo) ?? new Map<string, Paper>();
      const existing = papers.get(id);
      if (!existing || (existing.backfill && !row.backfill)) papers.set(id, { id, title: row.title, at: row.published_at, backfill: row.backfill });
      byRepo.set(repo, papers);
    }
  }
  return byRepo;
}

export async function githubActivity(repo: string, now: Date, read = guardedFetch): Promise<Snapshot> {
  const commits = new Map<string, Commit>();
  const params = new URLSearchParams({ since: new Date(+now - 35 * DAY).toISOString(), until: now.toISOString(), per_page: "100" });
  for (let page = 1; page <= 2; page++) {
    params.set("page", String(page));
    const res = await read(`https://api.github.com/repos/${repo}/commits?${params}`, {
      headers: { Accept: "application/vnd.github+json" }, maxBytes: 4_000_000, timeoutMs: 15_000, maxRedirects: 0,
    });
    if (res.status === 409) return { commits: [], complete: true }; // Empty Git repository.
    requireOk(res, repo);
    const rows: unknown = JSON.parse(res.text());
    if (!Array.isArray(rows)) throw new Error("Invalid GitHub commit list");
    for (const item of rows) {
      const sha = item?.sha;
      const at = new Date(item?.commit?.committer?.date ?? "");
      if (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha) || !Number.isFinite(+at)) throw new Error("Invalid GitHub commit");
      commits.set(sha, { sha, at });
    }
    if (!/rel="next"/.test(res.headers.get("link") ?? "")) return { commits: [...commits.values()], complete: true };
  }
  return { commits: [], complete: false }; // A partial baseline must never produce an alert.
}

export async function scanPaperGithub(now = new Date(), readActivity = githubActivity, readPatents = patentActivity, readOfficial = techinTimeline) {
  let projects = new Map<string,string>();
  let patentConfigError: string | undefined;
  try { projects = patentProjects(); }
  catch { patentConfigError = "Invalid PATENT_PROJECTS_JSON"; }
  const byRepo = await linkedPapers(now);
  const boundary = +now - 7 * DAY;
  const candidates = [...byRepo].filter(([, papers]) => [...papers.values()].some(p => !p.backfill && +p.at > boundary)).map(([repo]) => repo);
  const due = await sql<{ repo: string }[]>`SELECT r.repo FROM unnest(${[...new Set([...candidates,...projects.keys()])]}::text[]) AS r(repo)
    LEFT JOIN paper_github_checks c ON c.repo=r.repo
    WHERE c.checked_at IS NULL OR c.checked_at <= ${new Date(+now - 6 * 3600_000)}
    ORDER BY c.checked_at NULLS FIRST, r.repo LIMIT 4`;
  let created = 0;
  let checked = 0;
  let unavailable = 0;
  for (const { repo } of due) {
    let status = "ok";
    let stop = false;
    let patent: PatentWindow | undefined;
    const term = projects.get(repo);
    if (term) {
      try { patent = await readPatents(term, now); }
      catch (error) { status = "patents: " + (error instanceof Error ? error.message.slice(0, 180) : "unavailable"); }
    }
    const patentActive = !!patent && patent.recent.length * 4 > patent.prior;
    const official = term ? officialActivity(await readOfficial(term, new Date(+now - 35 * DAY), now, ["招投标分析","产业政策分析"]), term, now) : [];
    let snapshot: Snapshot | undefined;
    try { if (candidates.includes(repo) || patentActive || official.length) snapshot = await readActivity(repo, now); }
    catch (error) {
      status = error instanceof Error ? error.message.slice(0, 240) : "fetch failed";
      stop = error instanceof HttpStatusError && [403, 429].includes(error.status);
    }
    const papers = [...(byRepo.get(repo)?.values() ?? [])];
    const recentPapers = papers.filter(p => +p.at > boundary && !p.backfill);
    const prior = papers.filter(p => +p.at <= boundary).length;
    if (snapshot && !snapshot.complete) status = "incomplete history";
    const commits = (snapshot?.commits ?? []).filter(c => +c.at <= +now && +c.at > +now - 35 * DAY);
    const recent = commits.filter(c => +c.at > boundary).sort((a, b) => +b.at - +a.at || a.sha.localeCompare(b.sha));
    const past = commits.length - recent.length;
    const evidence = snapshot?.complete && recent.length * 4 > past ? recent[0] : undefined;
    const paperActive = recentPapers.length * 4 > prior;
    const paperEvidence = paperActive ? recentPapers.sort((a,b) => +b.at - +a.at || a.id.localeCompare(b.id))[0] : undefined;
    const count = await sql.begin(async tx => {
      let inserted = 0;
      if (term && official.length) {
        const channels: Activity[] = [...official];
        if (paperEvidence) channels.push({ channel: "arXiv", recent: recentPapers.length, prior,
          latest: { channel: "arXiv", title: paperEvidence.title, at: paperEvidence.at.toISOString(), reference: paperEvidence.id, url: "https://arxiv.org/abs/" + paperEvidence.id } });
        if (evidence) channels.push({ channel: "GitHub", recent: recent.length, prior: past,
          latest: { channel: "GitHub", title: repo, at: evidence.at.toISOString(), reference: evidence.sha, url: "https://github.com/" + repo + "/commit/" + evidence.sha } });
        if (patentActive && patent) {
          const p = [...patent.recent].sort((a,b) => b.date.localeCompare(a.date) || a.publication.localeCompare(b.publication))[0]!;
          channels.push({ channel: "专利", recent: patent.recent.length, prior: patent.prior,
            latest: { channel: "专利", title: p.title, at: p.date, reference: p.publication, url: "https://patents.google.com/patent/" + p.publication } });
        }
        if (channels.length >= 2) {
          const rows = await tx`INSERT INTO official_signal_alerts(repo,fingerprint,project_term,detected_at,channels)
            VALUES (${repo},${alertFingerprint(channels)},${term},${now},${JSON.stringify(channels)}::text::jsonb) ON CONFLICT DO NOTHING RETURNING repo`;
          inserted += rows.length;
        }
      }
      if (evidence && paperActive) {
        for (const paper of recentPapers) {
          const result = await tx`INSERT INTO paper_github_alerts
            (paper_id,repo,paper_title,paper_at,commit_sha,commit_at,papers_7d,papers_prior_28d,commits_7d,commits_prior_28d,detected_at)
            VALUES (${paper.id},${repo},${paper.title},${paper.at},${evidence.sha},${evidence.at},${recentPapers.length},${prior},${recent.length},${past},${now})
            ON CONFLICT (paper_id,repo) DO NOTHING RETURNING paper_id`;
          inserted += result.length;
        }
      }
      if (patent && term && patentActive && (paperEvidence || evidence)) {
        for (const entry of patent.recent) {
          const result = await tx`INSERT INTO patent_signal_alerts
            (repo,application,publication,patent_title,patent_date,project_term,patents_7d,patents_prior_28d,
             paper_id,paper_title,paper_at,papers_7d,papers_prior_28d,commit_sha,commit_at,commits_7d,commits_prior_28d,detected_at)
            VALUES (${repo},${entry.application},${entry.publication},${entry.title},${entry.date},${term},${patent.recent.length},${patent.prior},
                    ${paperEvidence?.id ?? null},${paperEvidence?.title ?? null},${paperEvidence?.at ?? null},${recentPapers.length},${prior},
                    ${evidence?.sha ?? null},${evidence?.at ?? null},${snapshot?.complete ? recent.length : null},
                    ${snapshot?.complete ? past : null},${now})
            ON CONFLICT (repo,application) DO NOTHING RETURNING application`;
          inserted += result.length;
        }
      }
      await tx`INSERT INTO paper_github_checks (repo,checked_at,status) VALUES (${repo},${now},${status})
        ON CONFLICT (repo) DO UPDATE SET checked_at=excluded.checked_at,status=excluded.status
        WHERE paper_github_checks.checked_at <= excluded.checked_at`;
      return inserted;
    });
    checked++;
    if (status !== "ok") unavailable++;
    created += count;
    if (stop) break;
  }
  return { created, checked, unavailable, linkedRepos:byRepo.size, recentProjects:candidates.length,
    patentProjects:projects.size, coverage:!candidates.length&&!projects.size?"no-input":!checked?"waiting":unavailable?"partial":"checked", ...(patentConfigError ? { patentConfigError } : {}) };
}

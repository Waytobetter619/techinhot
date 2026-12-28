import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync } from "node:fs";
import { closeDb, sql } from "@aihot/backend/db";
import { config } from "@aihot/backend/config";
import { passwordLogin, SESSION_COOKIE } from "@aihot/backend/admin/auth";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { buildApp } from "../../../apps/api/src/app.ts";
import { installModules } from "@aihot/backend/modules";
import { paperGithub } from "../server.ts";
import { githubActivity, scanPaperGithub } from "../signals.ts";

after(async () => { await stopBoss(); await closeDb(); });

const snapshot = (rows: { sha: string; date: string }[], next = false) => {
  const body = Buffer.from(JSON.stringify(rows.map(({ sha, date }) => ({ sha, commit: { committer: { date } } }))));
  return { body, text: () => body.toString(), headers: new Headers(next ? { link: '<page2>; rel="next"' } : {}), status: 200, truncated: false, url: "" };
};

test("published HQ-SAM evidence produces one durable alert and an authenticated inbox entry", async t => {
  // Public arXiv v1 and the default-branch commits returned for the 35 days ending at asOf.
  const f = JSON.parse(readFileSync(new URL("./hq-sam.json", import.meta.url), "utf8"));
  const now = new Date(f.asOf);
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES ('arxiv-sanity','学术雷达','external','T1','isolated')
    ON CONFLICT (id) DO UPDATE SET enabled=true`;
  await upsertMaterial({ sourceId: "arxiv-sanity", url: "https://arxiv.org/abs/" + f.paperId, title: f.title,
    publishedAt: new Date(f.published), discoveredAt: new Date(f.published), bodyText: f.link, via: "ingest" });
  const read = (repo: string, at: Date) => githubActivity(repo, at, async url => {
    assert.equal(new URL(url).pathname, "/repos/syscv/sam-hq/commits");
    assert.equal(new URL(url).searchParams.get("since"), "2023-05-04T00:00:00.000Z");
    return snapshot(f.commits);
  });
  const runs = await Promise.all([scanPaperGithub(now, read), scanPaperGithub(now, read)]);
  assert.equal(runs.reduce((n,x) => n+x.created, 0), 1);
  assert.equal((await scanPaperGithub(new Date(+now + 7 * 3600_000), repo => read(repo, now))).created, 0);

  const app = await buildApp();
  t.after(() => app.close());
  const url = "/api/admin/source-hub/paper-github";
  assert.equal((await app.inject({ url })).statusCode, 401);
  config.adminPassword = "paper-github-test-password";
  const session = await passwordLogin(config.adminPassword, "/admin", undefined);
  const result = await app.inject({ url, headers: { cookie: SESSION_COOKIE + "=" + session.token } });
  assert.equal(result.statusCode, 200);
  const [alert] = result.json().rows;
  assert.equal(alert.repo, "syscv/sam-hq");
  assert.equal(alert.paper_id, "2306.01567");
  assert.equal(alert.commit_sha, "86e1b75e2606edec64300e8787dd7efeae817bcd");
  assert.deepEqual([alert.papers_7d,alert.papers_prior_28d,alert.commits_7d,alert.commits_prior_28d], [1,0,18,0]);
});

test("live intake, exact repository matching, baseline suppression, partial GitHub history, and retry", async t => {
  const app = await buildApp();
  t.after(() => app.close());
  process.env.INGEST_TOKEN = "signals-local-ingest-token";
  const now = new Date();
  const ago = (days: number) => new Date(+now - days * 86_400_000);
  installModules([paperGithub]);
  t.after(() => installModules([]));
  // A digest claimed the URL before the academic feeder supplied the actual repository link.
  const first = await app.inject({ method: "POST", url: "/api/ingest/items", headers: { authorization: "Bearer " + process.env.INGEST_TOKEN },
    payload: { sourceId: "digest", items: [{ title: "Digest", url: "https://arxiv.org/abs/2612.00000", publishedAt: ago(1).toISOString() }] } });
  assert.equal(first.statusCode, 200);
  const links = ["https://github.com/A/Model", "https://github.com/B/Model", "https://github.com/C/Partial", "https://github.com/D/Quiet"];
  const push = (id: string, content: string, at: Date, backfill = false) => app.inject({ method: "POST", url: "/api/ingest/items",
    headers: { authorization: "Bearer " + process.env.INGEST_TOKEN },
    payload: { sourceId: "arxiv-sanity", items: [{ title: "Model", url: "https://arxiv.org/abs/" + id,
      content, publishedAt: at.toISOString(), raw: { _aihot: { backfill } } }] } });
  for (const [i, link] of links.entries()) assert.equal((await push("2612.0000" + i,link,ago(1))).statusCode,200);
  await push("2612.00004","Model https://github.com.evil.invalid/A/Model",ago(1));
  await push("2612.00005","https://github.com/e/backfill",ago(1),true);
  for (let i=0;i<4;i++) await push("2611.0000"+i,links[1]!,ago(12+i),true);
  const calls: string[] = [];
  const scan = () => scanPaperGithub(now, async repo => {
    calls.push(repo);
    const row = (days: number, n: number) => ({ sha: n.toString(16).padStart(40,"0"), date: ago(days).toISOString() });
    if (repo === "a/model") return githubActivity(repo, now, async () => snapshot([row(1,1),row(1,1)]));
    if (repo === "b/model") return githubActivity(repo, now, async () => snapshot([row(1,2)]));
    if (repo === "c/partial") return githubActivity(repo, now, async () => snapshot([row(1,3)],true));
    return githubActivity(repo, now, async () => snapshot([row(1,4),...Array.from({length:4},(_,i)=>row(10+i,5+i))]));
  });
  assert.equal((await scan()).created, 1);
  assert.deepEqual(calls.sort(),["a/model","b/model","c/partial","d/quiet"]);
  assert.equal((await sql`SELECT * FROM paper_github_alerts WHERE repo='a/model'`)[0]?.commits_7d,1);
  assert.equal((await sql`SELECT * FROM paper_github_alerts WHERE repo IN ('b/model','c/partial','d/quiet')`).length,0);
  assert.equal((await scan()).created, 0);
  const later = new Date(+now + 6 * 3600_000);
  const retried = await scanPaperGithub(later, async repo => ({complete:true,commits:repo==="c/partial" ? [{sha:"a".repeat(40),at:ago(1)}]:[]}));
  assert.equal(retried.created,1);
});

test("public RSS arXiv links survive flattened placeholders, names and withdrawn items are excluded",async()=>{
  const {linkedPapers}=await import("../signals.ts");
  const id="rss-arxiv-rect",url="https://arxiv.org/abs/2612.40326",now=new Date();
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'arXiv','rss','{}')`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,published_at,body_html,body_text)
    VALUES(${id},${id},${id},${url},'AnomalyPruning',${now},${now},${now},
    '<a href="https://github.com/HUST-SLOW/AnomalyPruning">this https URL</a>','this https URL')`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visible_after)
    VALUES(${id},'AnomalyPruning',${id},'news',${url},${now},${now},${now},${now},true,false,${now})`;
  const key="hust-slow/anomalypruning";
  assert.ok((await linkedPapers(now)).get(key)?.has("2612.40326"));
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  assert.ok(!(await linkedPapers(now)).has(key));
  await sql`UPDATE publications SET visibility='public' WHERE article_id=${id}`;
  await sql`UPDATE articles SET body_html=NULL,body_text='AnomalyPruning' WHERE id=${id}`;
  assert.ok(!(await linkedPapers(now)).has(key));
});

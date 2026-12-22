// A paused external source must not accept new reports or look healthy after a rejected push.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { IngestError, ingestItems } from "@aihot/backend/ingest/items";
import { listSourceHub } from "@aihot/backend/admin/source-hub";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { tag } from "./setup.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

test("a paused external source rejects pushed items without recording a successful fetch", async () => {
  const sourceId = `test-paused-ingest-${tag()}`;
  const lastOkAt = new Date("2026-09-01T00:00:00Z");
  await sql`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, enabled, health, last_ok_at)
    VALUES (${sourceId}, 'Paused external source', 'external', '{}'::jsonb, 'T2', 'editorial', false, 'paused', ${lastOkAt})`;

  await assert.rejects(
    ingestItems({ sourceId, items: [{ title: "New report", url: `https://example.org/${sourceId}` }] }),
    (error: unknown) => error instanceof IngestError && error.status === 409,
  );

  const [source] = await sql<{ last_ok_at: Date }[]>`SELECT last_ok_at FROM sources WHERE id = ${sourceId}`;
  const [articles] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM articles WHERE source_id = ${sourceId}`;
  assert.equal(source!.last_ok_at.toISOString(), lastOkAt.toISOString());
  assert.equal(articles!.count, 0);

  await sql`UPDATE sources SET enabled = true WHERE id = ${sourceId}`;
  assert.deepEqual(await ingestItems({ sourceId, items: [{ title: "New report", url: `https://example.org/${sourceId}` }] }), { ok: true, created: 1 });
});

test("an externally reported calendar day stays date-only through storage", async () => {
  const sourceId = `test-date-ingest-${tag()}`;
  await ingestItems({ sourceId, items: [{ title: "Calendar day", url: `https://example.org/${sourceId}`, publishedAt: "2026-10-13" }] });
  const [row] = await sql`SELECT publication_time, published_at_claim FROM articles WHERE source_id=${sourceId}`;
  assert.equal(row!.publication_time, "2026-10-13");
  assert.equal(row!.published_at_claim.toISOString(), "2026-10-13T00:00:00.000Z");
});

test("Miniflux sync logs count each entry once across retries, new batches and filter changes", async () => {
  const sourceId = "miniflux-1901";
  const metadata = { feedUrl: "https://example.org/miniflux/feed", category: "人工智能" };
  const report = (passedIds: number[], filteredIds: number[], feedUrl = metadata.feedUrl) => ingestItems({
    sourceId, sourceName: "AI News", miniflux: { ...metadata, feedUrl, passedIds, filteredIds },
    items: passedIds.map(id => ({ title: `Story ${id}`, url: `https://example.org/miniflux/${id}` })),
  });
  await sql`INSERT INTO source_registry (name,channel_type,feed_url) VALUES ('Manual','rss',${metadata.feedUrl})`;
  await report([], [1, 2]);
  await Promise.all([report([], [1, 2]), report([], [2, 3])]);
  const moved = metadata.feedUrl + "/v2";
  assert.equal((await report([2, 4], [3], moved)).created, 2);
  assert.equal((await report([4, 2], [], moved)).created, 0);

  const rows = await sql`SELECT id, feed_url, industry_tag, last_article_at FROM source_registry WHERE external_feed_id = ${sourceId}`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.feed_url, moved);
  assert.equal(rows[0]!.industry_tag, "人工智能");
  assert.ok(rows[0]!.last_article_at);
  const id = rows[0]!.id;
  assert.deepEqual((await sql`SELECT count(*)::int AS n, sum(fetched_count) AS fetched,
    sum(filtered_count) AS filtered, sum(pushed_count) AS pushed FROM source_sync_logs WHERE source_id=${id}`)[0],
    { n: 3, fetched: 4, filtered: 3, pushed: 2 });

  await sql`UPDATE sources SET enabled=false WHERE id=${sourceId}`;
  await assert.rejects(report([5], [], moved), /source paused/);
  const [failed] = await sql`SELECT status, error_msg FROM source_registry WHERE id=${id}`;
  assert.deepEqual(failed, { status: "error", error_msg: "source paused" });
  const [log] = await sql`SELECT status, pushed_count FROM source_sync_logs WHERE source_id=${id} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(log, { status: "failed", pushed_count: 0 });
  await sql`UPDATE sources SET enabled=true WHERE id=${sourceId}`;
  await report([5], [], moved);
  assert.equal((await sql`SELECT status FROM source_registry WHERE id=${id}`)[0]!.status, "active");
});

test("inconsistent Miniflux reports fail before registering a source", async () => {
  await assert.rejects(ingestItems({
    sourceId: "miniflux-1902", items: [], miniflux: { feedUrl: "https://example.org/bad", passedIds: [1], filteredIds: [1] },
  }), (error: unknown) => error instanceof IngestError && error.status === 400);
  assert.equal((await sql`SELECT id FROM source_registry WHERE external_feed_id='miniflux-1902'`).length, 0);
});

test("live feeder text reaches the stored body and historical observations never enter the article pipeline", async () => {
  const { archiveHistory, historyBatch } = await import("@aihot/backend/ingest/history");
  const sourceId = "history-" + tag();
  const url = "https://example.org/" + sourceId;
  const original = url.replace("https:", "http:") + "?utm_source=archive";
  const item = { url: original, title: "Historical context", publishedAt: "2026-01-01T00:00:00Z", raw: { techin: { site: "Example", industries: "AI" } } };
  const batch = historyBatch.parse({ sourceId, items: [item] });
  assert.equal((await archiveHistory(batch)).created, 1);
  assert.equal((await archiveHistory({ sourceId, items: [{ ...item, url }] })).created, 0);
  assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${sourceId}`).length, 0);
  const [archive] = await sql`SELECT title, url FROM techin_history WHERE source_id=${sourceId}`;
  assert.equal(archive?.title, item.title);
  assert.equal(archive?.url, original);
  await ingestItems({ sourceId, items: [{ url, title: "Live item", content: "A complete paper abstract." }] });
  assert.equal((await sql`SELECT body_text FROM articles WHERE source_id=${sourceId}`)[0]?.body_text, "A complete paper abstract.");
});

test("alphaXiv Hot enriches an existing paper without a second source or synthetic GitHub evidence", async () => {
  const id="2601.12345", sourceId="arxiv-sanity", url="https://arxiv.org/abs/"+id;
  const item={url,title:"Integration paper",content:"Test research abstract",publishedAt:new Date().toISOString(),raw:{arxiv:{id,version:1,code:[]}}};
  assert.equal((await ingestItems({sourceId,items:[item]})).created,1);
  const send=(rank:number, observedAt:string, paper=id, repository="example/paper")=>ingestItems({
    sourceId,items:[{...item,raw:{...item.raw,alphaxiv:{id:paper,rank,observedAt,repository,codeStatus:"found"}}}],
  });
  assert.equal((await send(1,"2026-12-01T03:00:00+00:00")).created,0);
  await send(3,"2026-12-01T04:00:00+00:00");
  await send(1,"2026-12-01T03:00:00+00:00");
  await assert.rejects(send(1,new Date().toISOString(),"2601.99999"),IngestError);
  await assert.rejects(send(1,new Date().toISOString(),id,"other/../untrusted"),IngestError);
  const items=await sql`SELECT raw FROM articles WHERE url=${url}`;
  assert.equal(items.length,1);
  assert.deepEqual(items[0]!.raw.arxiv.code,[]);
  assert.equal(items[0]!.raw.arxiv.version,1);
  const {rows}=await listSourceHub("references",{channel:"alphaxiv"});
  const row=rows.find(r=>r.url===url)!;
  assert.equal(row.rank,3);
  assert.deepEqual(row.papers,[id]);
  assert.deepEqual(row.repositories,["example/paper"]);
  assert.ok(!(await listSourceHub("references",{channel:"latent"})).rows.some(r=>r.url===url));
});

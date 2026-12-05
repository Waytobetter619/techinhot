import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { syncTrend } from "../scripts/feeders/trend-feeder.ts";
import { Reply, stub } from "./setup.ts";

test("TrendRadar resends a rejected page and confirms each successfully delivered row", async t => {
  const dir = mkdtempSync(join(tmpdir(), "trend-fixture-"));
  const db = new DatabaseSync(join(dir, "2026-12-04.db"));
  db.exec(`CREATE TABLE platforms(id TEXT,name TEXT); INSERT INTO platforms VALUES ('one','Platform');
    CREATE TABLE news_items(id INTEGER,title TEXT,platform_id TEXT,rank INTEGER,url TEXT,mobile_url TEXT,first_crawl_time TEXT);
    INSERT INTO news_items VALUES(1,'Paper','one',1,'https://example.com/paper','','12:00')`);
  db.close();
  const state = new DatabaseSync(":memory:");
  const api = await stub((n, req) => {
    const batch = JSON.parse(req.body);
    assert.equal(batch.sourceId,"trend-one");
    assert.equal(batch.items[0].publishedAt, undefined);
    return n === 1 ? new Reply(503, {}) : { ok: true };
  });
  t.after(async () => { state.close(); await api.close(); rmSync(dir,{ recursive:true, force:true }); });
  await assert.rejects(syncTrend(dir, state, api.url, "test"));
  await syncTrend(dir, state, api.url, "test");
  await syncTrend(dir, state, api.url, "test");
  assert.equal(api.hits(), 2);
});

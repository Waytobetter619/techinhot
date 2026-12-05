// Exercise the feeder, both HTTP APIs, and PostgreSQL together. Re-deliver the
// first unread page as Miniflux would after a lost mark-as-read acknowledgement.
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../apps/api/src/app.ts";
import { config } from "@aihot/backend/config";
import { passwordLogin, SESSION_COOKIE } from "@aihot/backend/admin/auth";
import { closeDb } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";

test("Miniflux articles and filter decisions reach the admin console once across a redelivery", async (t) => {
  const token = tag();
  const feed = { id: 417, title: "半导体动态", site_url: "https://example.org", feed_url: "https://example.org/feed", category: { title: "半导体" } };
  const entries = ["芯片设计", "促销"].map((title, i) => ({
    id: i + 1, title, url: `https://example.org/${token}/${i}`, published_at: new Date().toISOString(), content: title, feed,
  }));
  const acknowledgements: number[][] = [];
  const miniflux = await stub((_hit, req) => {
    if (req.url === "/v1/entries") {
      acknowledgements.push(JSON.parse(req.body).entry_ids);
      return {};
    }
    assert.ok(req.url.startsWith("/v1/entries?status=unread"));
    return { entries, total: entries.length };
  });
  const app = await buildApp();
  t.after(async () => { await app.close(); await miniflux.close(); await stopBoss(); await closeDb(); });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  Object.assign(process.env, { MINIFLUX_URL: miniflux.url, MINIFLUX_API_KEY: "fixture-key", TECHINHOT_API_URL: base,
    TECHINHOT_INGEST_PATH: "/api/ingest/items", INGEST_TOKEN: `integration-${token}`,
    FEEDER_WHITELIST: "", FEEDER_BLACKLIST: "促销", FEEDER_MARK_FILTERED_READ: "true" });
  const { runOnce } = await import("../scripts/feeders/miniflux-feeder.ts");
  await runOnce();
  await runOnce();
  assert.deepEqual(acknowledgements, [[1, 2], [1, 2]]);

  config.adminPassword = "source-hub-pipeline-test-password";
  const session = await passwordLogin(config.adminPassword, "/admin", undefined);
  const read = async (resource: string) => {
    const response = await app.inject({ url: `/api/admin/source-hub/${resource}`, headers: { cookie: `${SESSION_COOKIE}=${session.token}` } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().rows;
  };
  const source = (await read("sources")).find((row: { external_feed_id: string }) => row.external_feed_id === "miniflux-417");
  assert.equal(source.name, feed.title);
  const logs = await read(`sync-logs?sourceId=${source.id}`);
  assert.deepEqual(logs.map((r: Record<string, number>) => [r.fetched_count, r.filtered_count, r.pushed_count]), [[2, 1, 1]]);
  const [metric] = await read(`metrics?sourceId=${source.id}`);
  assert.deepEqual([metric.fetched_7d, metric.pushed_7d, metric.selected_7d], [2, 1, 0]);
  assert.deepEqual(await read(`costs?sourceId=${source.id}`), []);
});

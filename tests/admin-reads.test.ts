// The source list shows each source's health and why it fails, failing sources first.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { config } from "@aihot/backend/config";
import { passwordLogin, SESSION_COOKIE } from "@aihot/backend/admin/auth";
import { registerAdmin } from "../apps/api/src/routes/admin.ts";
import { closeDb, sql } from "@aihot/backend/db";
import { listSources } from "@aihot/backend/admin/sources";

after(closeDb);

test("the source list shows health and the failure reason, failing sources first", async () => {
  await sql`INSERT INTO sources (id, name, kind, health, fail_count, last_error) VALUES
    ('list-ok', 'List A', 'rss', 'ok', 0, NULL), ('list-failing', 'List B', 'rss', 'failing', 6, 'HTTP 503')`;
  const { rows, totals } = await listSources({ q: "List" });
  assert.deepEqual(rows.map(({ id, health, fail_count, last_error }) => ({ id, health, fail_count, last_error })), [
    { id: "list-failing", health: "failing", fail_count: 6, last_error: "HTTP 503" },
    { id: "list-ok", health: "ok", fail_count: 0, last_error: null },
  ]);
  assert.equal(totals.failing, 1);
});

test("source hub admin reads require a session and expose scoped, paginated records and seven-day metrics", async (t) => {
  const app = Fastify();
  registerAdmin(app);
  const original = { devAdmin: config.devAdmin, adminPassword: config.adminPassword };
  t.after(async () => { Object.assign(config, original); await app.close(); });
  config.devAdmin = null;
  config.adminPassword = "source-hub-admin-test-password";
  const base = "/api/admin/source-hub";
  for (const list of ["sources", "sync-logs", "costs", "metrics"]) {
    const denied = await app.inject({ url: `${base}/${list}` });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.headers["cache-control"], "no-store");
  }
  const { token } = await passwordLogin(config.adminPassword, "/admin", "source hub test");
  const headers = { cookie: `${SESSION_COOKIE}=${token}` };
  const get = async (path: string) => {
    const res = await app.inject({ url: `${base}/${path}`, headers });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  const [first, second] = await sql<{ id: number }[]>`
    INSERT INTO source_registry (name, channel_type, feed_url) VALUES
    ('Alpha', 'rss', 'https://example.org/alpha'), ('Beta', 'rss', 'https://example.org/beta') RETURNING id`;
  const a = first!.id, b = second!.id;
  await sql`INSERT INTO source_sync_logs (source_id, run_at, fetched_count, pushed_count, selected_count, status) VALUES
    (${a}, now(), 8, 5, 2, 'success'), (${a}, now() - interval '8 days', 50, 30, 10, 'success'),
    (${b}, now(), 4, 0, 0, 'partial')`;
  await sql`INSERT INTO source_cost_ledger (source_id, article_id, stage, model_name, prompt_tokens, completion_tokens, cost_cny, created_at)
    VALUES (${a}, 'new', 'summary', 'test', 100, 20, 0.125, now()),
           (${a}, 'old', 'prescreen', 'test', 900, 50, 2, now() - interval '8 days'),
           (${b}, 'other', 'score_1', 'test', 5, 2, 1, now())`;

  const source = await get(`sources?sourceId=${a}`);
  assert.deepEqual(source.rows.map((row: { name: string }) => row.name), ["Alpha"]);
  const logs = await get(`sync-logs?sourceId=${a}`);
  assert.deepEqual(logs.rows.map((row: { fetched_count: number }) => row.fetched_count), [8, 50]);
  const costs = `costs?sourceId=${a}&pageSize=1`;
  const page1 = await get(costs);
  assert.equal(page1.rows.length, 1);
  assert.equal(page1.rows[0].article_id, "new");
  assert.equal(page1.hasMore, true);
  const page2 = await get(`${costs}&page=2`);
  assert.equal(page2.rows[0].article_id, "old");
  assert.equal(page2.hasMore, false);

  const { rows } = await get(`metrics?sourceId=${a}`);
  assert.equal(rows.length, 1);
  const m = rows[0];
  assert.deepEqual([m.id, m.fetched_7d, m.pushed_7d, m.selected_7d, m.total_tokens_7d, m.total_cost_cny_7d, m.cost_per_selected_cny],
    [a, 8, 5, 2, 120, 0.125, 0.0625]);
  assert.equal((await get(`metrics?sourceId=${b}`)).rows[0].cost_per_selected_cny, null);
  assert.deepEqual((await get(`${costs}&page=3`)).rows, []);
  for (const query of ["sourceId=abc", "page=0", "pageSize=101"]) {
    assert.equal((await app.inject({ url: `${base}/costs?${query}`, headers })).statusCode, 400);
  }
  assert.equal((await app.inject({ method: "POST", url: `${base}/costs`, headers })).statusCode, 404);
});

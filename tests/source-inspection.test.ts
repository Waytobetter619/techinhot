import { stub } from "./setup.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { buildApp } from "../apps/api/src/app.ts";
import { sql, closeDb } from "@aihot/backend/db";
import { config } from "@aihot/backend/config";
import { passwordLogin, SESSION_COOKIE } from "@aihot/backend/admin/auth";
import { registerSourceJobs } from "@aihot/backend/jobs/sources";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";

test("authenticated probe and repair jobs derive, validate and apply real selectors", async t => {
  config.adminPassword = "source-inspection-local-test";
  config.allowPrivateNetworkFetch = true;
  let selector = "article";
  const llm = await stub(() => ({ choices: [{ message: { content: JSON.stringify({
    itemSelector: selector, titleSelector: "a", linkSelector: "a",
  }) } }] }));
  Object.assign(process.env, { LLM_BASE_URL: llm.url, LLM_MODEL: "local-fixture", LLM_API_KEY: "test-key" });
  const publisher = createServer((req, res) => res.end("<main><h1>" + (req.url === "/another" ? "Revised page" : "Research") + "</h1><article><a href='/one'>First paper</a></article><article><a href='/two'>Second paper</a></article></main>"));
  await new Promise<void>(resolve => publisher.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (publisher.address() as {port:number}).port;
  const app = await buildApp();
  t.after(async () => { await app.close(); await stopBoss(); publisher.close(); await llm.close(); await closeDb(); });
  await registerSourceJobs(await getBoss({ supervise: true }));
  const session = await passwordLogin(config.adminPassword, "/admin", undefined);
  const cookie = SESSION_COOKIE + "=" + session.token;
  const csrf = (await app.inject({ url: "/api/admin/me", headers: { cookie } })).json().csrf;
  const submit = async (path: string, payload: Record<string, string>) => {
    const queued = await app.inject({ method: "POST", url: path, headers: { cookie, "x-csrf-token": csrf }, payload });
    assert.equal(queued.statusCode, 202, queued.body);
    for (let i = 0; i < 120; i++) {
      const job = (await app.inject({ url: "/api/sources/jobs/" + queued.json().jobId, headers: { cookie } })).json();
      if (["failed","completed"].includes(job.state)) return job;
      await sleep(100);
    }
    assert.fail("worker did not finish");
  };
  assert.equal((await app.inject({ method: "POST", url: "/api/sources/probe", payload: { input: url } })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/sources/probe", headers: { cookie }, payload: { input: url } })).statusCode, 403);
  const probe = await submit("/api/sources/probe", { input: url });
  assert.equal(probe.state, "completed", JSON.stringify(probe));
  assert.equal(probe.result.samples.length, 2);
  await sql`INSERT INTO sources (id,name,kind,config,tier,participation_mode,enabled,last_error)
    VALUES ('fixture-probe','fixture','web_list',${sql.json({ url, itemSelector: ".old" })},'T2','isolated',true,'no items matched (html)')`;
  const fixed = await submit("/api/sources/fixture-probe/heal", {});
  assert.equal(fixed.result.status, "rule_applied", JSON.stringify(fixed));
  assert.equal((await sql`SELECT config FROM sources WHERE id='fixture-probe'`)[0]?.config.itemSelector, "article");
  assert.equal((await sql`SELECT * FROM audit_log WHERE action='source.heal'`).length, 1);
  selector = ".absent";
  // A fresh document/subject forces a distinct receipt, even when the model is the same.
  const rejected = await submit("/api/sources/probe", { input: url + "/another" });
  assert.equal(rejected.state, "failed");
});

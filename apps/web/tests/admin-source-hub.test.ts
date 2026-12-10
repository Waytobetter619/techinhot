import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeApi, startWebServer } from "./web-server.ts";

test("source hub forwards the admin session, preserves the source filter, and distinguishes incomplete costs from zero", async (t) => {
  const cookie = "aihot_admin=synthetic-session";
  let fail = false;
  const requested: string[] = [];
  const api = fakeApi((url, res, req) => {
    if (!url.pathname.startsWith("/api/admin/")) return;
    if (req.headers.cookie !== cookie) { res.statusCode = 401; return {}; }
    if (url.pathname === "/api/admin/me") return { name: "示例管理员", dev: false };
    if (url.pathname === "/api/admin/nav-counts") return {};
    requested.push(url.pathname + url.search);
    if (fail) { res.statusCode = 503; return {}; }
    const page = Number(url.searchParams.get("page") ?? "1");
    if (url.pathname.endsWith("/metrics")) return { page, hasMore: false, rows: [{
      id: 7, name: "产业观察", fetched_7d: 2, pushed_7d: 1, selected_7d: 0, total_tokens_7d: null,
      total_cost_cny_7d: null, unpriced_calls_7d: 1, cost_per_selected_cny: null,
    }] };
    if (url.pathname.endsWith("/costs")) return { page, hasMore: false, rows: [] };
    return {};
  });
  const web = await startWebServer(api);
  t.after(() => web.stop());
  const url = web.origin + "/admin/source-hub";
  const denied = await fetch(url, { redirect: "manual" });
  assert.equal(denied.status, 302);
  assert.match(denied.headers.get("location") ?? "", /auth\/login/);

  const headers = { cookie };
  const overview = await fetch(url, { headers });
  assert.equal(overview.status, 200);
  const html = await overview.text();
  assert.match(html, /产业观察/);
  assert.match(html, /1 笔未完整计价/);
  assert.match(html, /href="\/admin\/source-hub\?view=costs&amp;sourceId=7"/);

  const detail = await fetch(url + "?view=costs&sourceId=7&page=2", { headers });
  assert.equal(detail.status, 200);
  const detailHtml = await detail.text();
  assert.match(detailHtml, /暂无成本记录/);
  assert.match(detailHtml, /上一页/);
  assert.ok(requested.includes("/api/admin/source-hub/costs?pageSize=25&sourceId=7&page=2"));

  fail = true;
  const error = await fetch(url + "?view=costs&sourceId=7", { headers });
  assert.equal(error.status, 503);
  assert.match(await error.text(), /暂时无法读取信源中心数据/);
});

test("research workspace loads saved evidence, versioned exports and real radar links through the admin session", async t => {
  const id="ef0b86da-2566-424d-8872-7ea6bc50945d",cookie="aihot_admin=research-test";
  const web=await startWebServer(fakeApi((url,res,req)=>{
    if (!url.pathname.startsWith("/api/admin/")) return;
    if (req.headers.cookie!==cookie) {res.statusCode=401;return {};}
    if (url.pathname.endsWith("/me")) return {name:"测试管理员",dev:false};
    if (url.pathname.endsWith("/research/editions")) return [{kind:"weekly",key:"2026-W49",title:"产业周报",label:"周报"}];
    if (url.pathname.endsWith("/research/radar")) return {hot:[{topic:"新技术",origin:"story/one",sourceCount:2}],signals:[]};
    if (url.pathname.endsWith("/research/"+id)) return {id,topic:"测试专题",created_at:"2026-12-01",created_by:"test",coverage:[{channel:"Techin",status:"ok",count:1}],
      evidence:[{channel:"公告",title:"已核对的公告",at:"2026-12-01",reference:"P1",url:"https://example.org/source"}],
      revisions:[{version:1,body:"研究正文",note:"",author:"test",saved_at:"2026-12-01"}]};
    if (url.pathname.endsWith("/research")) return [{id,topic:"测试专题",created_at:"2026-12-01"}];
    return {};
  }));
  t.after(()=>web.stop());
  const page=await fetch(web.origin+"/admin/research?id="+id,{headers:{cookie}});
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/已核对的公告/);assert.ok(html.includes("/word/1"));assert.match(html,/新技术/);assert.ok(html.includes("/weekly/2026-W49"));
});

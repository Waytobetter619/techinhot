import {test} from "node:test";
import assert from "node:assert/strict";
import {organize} from "../app/features/intelligence/evidence.ts";

test("a shipment plan and its correction retain different evidence and the original quotes",()=>{
  const items=organize([
    {title:"预计明年量产",url:"https://example.org/a"},
    {title:"公司澄清",excerpt:"尚未进入量产。",url:"https://example.org/b"}
  ]);
  const milestones=items.find(t=>t.stage==="生产与交付")!;
  assert.equal(milestones.domains,1);
  assert.deepEqual(milestones.claims.map(c=>[c.ref,c.quote,c.qualifier]),[[1,"预计明年量产","计划或预期"],[2,"尚未进入量产","需复核"]]);
});

import {chromium,expect} from "@playwright/test";
import {fakeApi,startWebServer,visit} from "./web-server.ts";

test("team sign-out clears private data before another member signs in",async t=>{
  let confirmed=false;
  const api=fakeApi((url,res,req)=>{
    if(!url.pathname.startsWith("/api/team")) return;
    const team=req.headers.authorization==="Bearer fixture-A"?"甲":req.headers.authorization==="Bearer fixture-B"?"乙":null;
    if(!team){res.statusCode=401;return {detail:"凭据无效"};}
    if(url.pathname==="/api/team") return {team,name:team+"成员",role:team==="甲"?"editor":"reader",
      budget:{month:"2026-12",monthly_tokens:500,spent:100,held:0,remaining:400}};
    if(url.pathname.endsWith("/pool")) return {sources:[{id:"pub",name:"产业观察",industries:["新能源"],topics:["电池"],interval_minutes:30}],providers:{}};
    if(url.pathname.endsWith("/investigations"))return {id:"draft"};
    if(url.pathname.endsWith("/investigations/draft"))return {state:"completed",result:{name:"自动跟踪样例",count:5,matched:4,
      plan:{mode:"feed",include:["电池"],exclude:[],assisted:false},samples:[{title:"电池材料进展",url:"https://example.org/one"}]}};
    if(url.pathname.endsWith("/draft/confirm")){confirmed=true;return {id:"monitor"};}
    if(url.pathname.endsWith("/watches")) return confirmed && team==="甲"?[{id:"monitor",name:"自动跟踪样例",kind:"address",terms:["电池"]}]:[];
    if(url.pathname.endsWith("/stream")) return {items:[],more:false};
    if(url.pathname.endsWith("/sources")) return [{id:"s",name:team+"的内部信源",url:"https://example.org/"}];
    if(url.pathname.endsWith("/reports")) return [{id:"r",topic:team+"的专题"}];
    if(url.pathname.endsWith("/editions")) return [];
  });
  const web=await startWebServer(api);t.after(()=>web.stop());
  const browser=await chromium.launch({channel:"chromium"});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(15000);await visit(page,web.origin+"/team");
  await page.getByLabel("成员凭据").fill("fixture-A");await page.getByRole("button",{name:"进入工作区"}).click();
  await page.getByRole("button",{name:"浏览信源池"}).click();
  await expect(page.getByText("产业观察")).toBeVisible();
  await page.getByRole("button",{name:"添加网址"}).click();
  await expect(page.getByLabel("信源地址")).toBeVisible();
  await page.getByLabel("信源地址").fill("https://example.org/feed");
  await page.getByRole("button",{name:"试采并预览"}).click();
  await expect(page.getByText("电池材料进展")).toBeVisible();
  assert.equal(confirmed,false);
  await page.getByRole("button",{name:"确认并持续关注"}).click();
  await expect(page.getByRole("heading",{name:"我的监测"})).toBeVisible();
  await expect(page.getByText("自动跟踪样例")).toBeVisible();
  await page.setViewportSize({width:375,height:812});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByRole("button",{name:"研究报告"}).click();
  await expect(page.getByRole("checkbox",{name:"甲的内部信源"})).toBeVisible();
  await page.getByRole("button",{name:"退出团队"}).click();
  await expect(page.getByText("甲的专题")).toHaveCount(0);
  await page.getByLabel("成员凭据").fill("fixture-B");await page.getByRole("button",{name:"进入工作区"}).click();
  await expect(page.getByRole("button",{name:"乙的专题"})).toBeVisible();
  await expect(page.getByText("甲的内部信源")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"保存订阅"})).toHaveCount(0);
  await page.reload();await expect(page.getByLabel("成员凭据")).toBeVisible();
});

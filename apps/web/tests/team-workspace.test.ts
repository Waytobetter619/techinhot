import {test} from "node:test";
import {chromium,expect} from "@playwright/test";
import {fakeApi,startWebServer,visit} from "./web-server.ts";

test("team sign-out clears private data before another member signs in",async t=>{
  const api=fakeApi((url,res,req)=>{
    if(!url.pathname.startsWith("/api/team")) return;
    const team=req.headers.authorization==="Bearer fixture-A"?"甲":req.headers.authorization==="Bearer fixture-B"?"乙":null;
    if(!team){res.statusCode=401;return {detail:"凭据无效"};}
    if(url.pathname==="/api/team") return {team,name:team+"成员",role:team==="甲"?"editor":"reader",
      budget:{month:"2026-12",monthly_tokens:500,spent:100,held:0,remaining:400}};
    if(url.pathname.endsWith("/sources")) return [{id:"s",name:team+"的内部信源",url:"https://example.org/"}];
    if(url.pathname.endsWith("/reports")) return [{id:"r",topic:team+"的专题"}];
    if(url.pathname.endsWith("/editions")) return [];
  });
  const web=await startWebServer(api);t.after(()=>web.stop());
  const browser=await chromium.launch({channel:"chromium"});t.after(()=>browser.close());
  const page=await browser.newPage();await visit(page,web.origin+"/team");
  await page.getByLabel("成员凭据").fill("fixture-A");await page.getByRole("button",{name:"进入工作区"}).click();
  await expect(page.getByRole("checkbox",{name:"甲的内部信源"})).toBeVisible();
  await page.getByRole("button",{name:"退出团队"}).click();
  await expect(page.getByText("甲的专题")).toHaveCount(0);
  await page.getByLabel("成员凭据").fill("fixture-B");await page.getByRole("button",{name:"进入工作区"}).click();
  await expect(page.getByRole("button",{name:"乙的专题"})).toBeVisible();
  await expect(page.getByText("甲的内部信源")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"保存订阅"})).toHaveCount(0);
  await page.reload();await expect(page.getByLabel("成员凭据")).toBeVisible();
});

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

test("guests see public metrics and members without subscriptions start with source packs, then visit the shared home", {timeout:45000},async()=>{
  const requests:string[]=[];
  const api=fakeApi((url,res,req)=>{
    if(url.pathname==="/api/site/timeline")return {filters:{channel:"all",category:null,tag:null},cards:[],dayCounts:{},nextCursor:null,hot:[{rank:1,title:"芯片产业热点",heat:18,trend:"up",storyPublicId:"event",itemId:null,participants:[],participantCount:0}]};
    if(url.pathname==="/api/site/hot")return {windowHours:48,entries:[]};
    if(url.pathname==="/api/site/pulse")return {hours:Array(24).fill(3),week:163,sources:30,ranking:[],topics:[],latest:[]};
    if(!url.pathname.startsWith("/api/team"))return;
    requests.push(url.pathname);
    if(url.pathname==="/api/team/login")return {token:"fixture",account:{team:"量子团队",name:"编辑",role:"editor",budget:{remaining:300}}};
    if(req.headers.authorization!=="Bearer fixture"){res.statusCode=401;return {};}
    if(url.pathname.endsWith("/packs"))return {items:[],news:[]};
    if(url.pathname.endsWith("/industry/atlas"))return {page:null,list:[],total:0,kinds:[]};
    if(url.pathname.endsWith("/investigations"))return {id:"research-1"};
    if(url.pathname.endsWith("/investigations/research-1"))return {state:"completed",result:{
      status:"生成并复核",indexStatus:"已联合检索",at:new Date().toISOString(),terms:["芯片"],remote:[],claims:[{kind:"事实",text:"产品已发布",refs:["E1"]}],
      refs:[{id:"E1",title:"产品公告",channel:"资讯原文",source:"测试新闻",url:"https://example.org/story",quote:"推出全新芯片产品",link:{document:"doc-73",chunk:"chunk-24"},entities:["测试芯片企业"],events:["产品 · 发布"],version:"v1",offset:1}]}};
    if(url.pathname.endsWith("/pool"))return {sources:[],providers:{weknora:true}};
    if(url.pathname.endsWith("/watches"))return [];
    if(url.pathname.endsWith("/industry"))return {summary:{entities:1,events:2,documents:3},entities:[],events:[]};
    return {};
  });
  const web=await startWebServer(api);
  try {
    const browser=await chromium.launch({channel:"chromium"});
    try {
      const page=await browser.newPage();
      page.setDefaultTimeout(10000);
      await visit(page,web.origin+"/");
      await expect(page.getByText("163条",{exact:true})).toBeVisible();
      assert.deepEqual(requests,[]);
      const nav=page.getByRole("navigation",{name:"主导航"});
      assert.deepEqual(await nav.getByRole("link").allTextContents(),["情报纵览","信源挖掘","监测管理","产业日报","知识问答"]);
      await expect(page.getByText("芯片产业热点",{exact:true})).toHaveCount(1);
      await expect(page.getByRole("link",{name:/芯片产业热点/})).toHaveAttribute("href","/story/event");
      await expect(nav.getByRole("link",{name:"情报纵览"})).toHaveAttribute("aria-current","page");
      await expect(nav.getByRole("link",{name:/全部动态|我的关注|AI 精选/})).toHaveCount(0);
      const scopes=page.getByRole("group",{name:"情报范围"});
      await expect(scopes.getByRole("link",{name:"AI 精选"})).toHaveAttribute("aria-current","page");
      await expect(scopes.getByRole("link",{name:"我的关注"})).toHaveAttribute("href","/team?view=mine");
      await page.getByRole("link",{name:"更多与设置"}).click();
      await expect(page.getByRole("link",{name:/Agent 接入/})).toBeVisible();
      await expect(page.getByRole("link",{name:"意见反馈"})).toBeVisible();
      await nav.getByRole("link",{name:"情报纵览"}).click();
      await expect(page.getByText("163条",{exact:true})).toBeVisible();
      await page.getByRole("link",{name:"登录团队账号"}).click();
      await page.getByLabel("账号").fill("fixture");
      await page.getByLabel("密码").fill("fixture-pass");
      await page.getByRole("button",{name:"进入工作区"}).click();
      await expect(page).toHaveURL(web.origin+"/team?view=sources");
      await expect(page.getByRole("button",{name:"新建空白包"})).toBeVisible();
      await nav.getByRole("link",{name:"情报纵览"}).click();
      await expect(page).toHaveURL(web.origin+"/");
      await expect(nav.getByRole("link",{name:"情报纵览"})).toHaveAttribute("aria-current","page");
      await expect(page.getByText("量子团队 · 编辑")).toBeVisible();
      await expect(page.getByText("2条",{exact:true})).toBeVisible();
      await nav.getByRole("link",{name:"知识问答"}).click();
      await page.getByLabel("输入问题").fill("芯片进展");
      await page.getByRole("button",{name:"深度研究"}).click();
      await page.getByRole("button",{name:/E1.*测试新闻/}).click();
      await expect(page.getByText("推出全新芯片产品")).toBeVisible();
      await expect(page.getByText(/WeKnora 文档 doc-73.*chunk-24/)).toBeVisible();
      await expect(page.getByText(/相关实体.*测试芯片企业/)).toBeVisible();
      await expect(page.getByText("已联合检索")).toBeVisible();
      const kb=page.getByRole("checkbox",{name:/联合检索知识库/});
      await expect(kb).toBeDisabled();
      const scope=page.getByLabel("问答范围");
      await scope.selectOption("all");await kb.check();await expect(scope).toHaveValue("all");
      await scope.selectOption("personal");await expect(kb).not.toBeChecked();await expect(kb).toBeDisabled();
      await nav.getByRole("link",{name:"情报纵览"}).click();
      await expect(page).toHaveURL(web.origin+"/");
      await expect(page.getByText("2条",{exact:true})).toBeVisible();
      await page.getByRole("button",{name:"退出团队"}).click();
      await expect(page.getByText("量子团队 · 编辑")).toHaveCount(0);
      await expect(page.getByText("2条",{exact:true})).toHaveCount(0);
      await expect(page.getByText("163条",{exact:true})).toBeVisible();
    } finally {await browser.close();}
  } finally {await web.stop();}
});

test("team sign-out clears private data before another member signs in",async t=>{
  let verified=false,confirmed=false,reviewed=false,trials=0,discovery=false,searches=0,prepared=false;
  const api=fakeApi(async (url,res,req)=>{
    if(!url.pathname.startsWith("/api/team")) return;
    if(url.pathname==="/api/team/login"){
      const body=JSON.parse(await new Promise<string>(r=>{let d="";req.on("data",c=>d+=c);req.on("end",()=>r(d));}));
      if(body.username==="user-a"&&body.password==="pass123") return {token:"fixture-A",account:{team:"甲",name:"甲成员",username:"user-a",role:"editor",budget:{month:"2026-12",monthly_tokens:500,spent:100,held:0,remaining:400}}};
      if(body.username==="user-b"&&body.password==="pass123") return {token:"fixture-B",account:{team:"乙",name:"乙成员",username:"user-b",role:"reader",budget:{month:"2026-12",monthly_tokens:500,spent:100,held:0,remaining:400}}};
      res.statusCode=401;return {detail:"账号或密码错误"};
    }
    if(url.pathname==="/api/team/logout") return {ok:true};
    const team=req.headers.authorization==="Bearer fixture-A"?"甲":req.headers.authorization==="Bearer fixture-B"?"乙":null;
    if(!team){res.statusCode=401;return {detail:"凭据无效"};}
    if(url.pathname==="/api/team") return {team,name:team+"成员",role:team==="甲"?"editor":"reader",
      budget:{month:"2026-12",monthly_tokens:500,spent:100,held:0,remaining:400}};
    if(url.pathname.endsWith("/industry")){
      const event={record_key:"doc",event_key:"event",actor:"宁德时代",category:"投资扩产",stage:"投资建设",
        status:"计划或预期",title:"企业官网公告",url:"https://example.org/catl",source:"企业官网",revision:1,amount:5000000000,currency:"CNY",
        evidence_field:"title",quote:"CATL 拟投资50亿元新建工厂",details:{amount_text:"50亿元",partners:[]},
        related:[{name:"宁德时代",kind:"企业",key:"catl"}]};
      return {summary:{entities:1,events:1,documents:1},
        entities:[{entity_key:"catl",kind:"企业",name:"宁德时代",aliases:["CATL"],documents:1,url:event.url}],events:[event]};
    }
    if(url.pathname.endsWith("/knowledge/review")){reviewed=true;return {id:1};}
    if(url.pathname.endsWith("/knowledge"))return {counts:[],analyzed:2,nodes:[{id:1,name:"芯片",kind:"产业主题",level:"多源线索",
      decision:reviewed?"跟进":null,finding:"来自两篇资料",next:"核实来源",history:[],links:[{target:"算力",count:1}],
      docs:[{id:"d1",title:"材料甲",related:["算力"],url:"https://example.org/a"},{id:"d2",title:"材料乙",related:[],url:"https://example.net/b"}]}]};
    if(url.pathname.endsWith("/packs"))return {items:[],news:[]};
    if(url.pathname.endsWith("/pool")) return {sources:[{id:"pub",name:"产业观察",industries:["新能源"],topics:["电池"],interval_minutes:30}],providers:{yuanbao:true}};
    if(url.pathname.endsWith("/source-report"))return {rows:[{name:"固态电池",id:"one",kind:"topic",alert:"主题缺口",week:0,previous:0,publishers:0,described:0}],coverage:[]};
    if(url.pathname.endsWith("/discovery"))return {topics:[],candidates:[{id:"idea",name:"测试协会",topic:"芯片",reason:"技术更新",
      decision:verified?"approved":"pending",verified_url:verified?"https://example.org/news":null,assisted:true,search_term:"测试协会 官网"}]};
    if(url.pathname.endsWith("/candidates/idea/review")){verified=true;return {id:"idea"};}
    if(url.pathname.endsWith("/search-reviews")){prepared=true;return {id:"review",query:"测试协会 官网"};}
    if(url.pathname.endsWith("/investigations")){
      if(!discovery){discovery=true;return {id:"suggestions"};}
      if(prepared){searches++;prepared=false;return {id:"search"};}
      return {id:++trials===1?"empty":"draft"};
    }
    if(url.pathname.endsWith("/investigations/suggestions"))return {state:"completed",result:{assisted:true,
      candidates:[],keywords:["芯片"],leads:[{name:"测试协会",reason:"核实行业新闻",query:"测试协会 官网"}]}};
    if(url.pathname.endsWith("/investigations/search"))return {state:"completed",result:{results:[]}};
    if(url.pathname.endsWith("/investigations/empty"))return {state:"completed",result:{name:"待调整",count:5,matched:0,samples:[],clarification:"需要更宽的关键词"}};
    if(url.pathname.endsWith("/investigations/draft"))return {state:"completed",result:{name:"自动跟踪样例",count:5,matched:4,
      attempts:[{label:"网站关联订阅",count:5,matched:4},{label:"文章列表",count:2,matched:1}],
      recommendation:"网站关联订阅",plan:{mode:"feed",include:[],exclude:[],assisted:false},samples:[{title:"电池材料进展",url:"https://example.org/one"}]}};
    if(url.pathname.endsWith("/source-requests"))return req.method==="GET"?[]:[{url:"https://example.org/feed",state:"pending"}];
    if(url.pathname.endsWith("/draft/confirm")){confirmed=true;return {id:"monitor"};}
    if(url.pathname.endsWith("/watches")) return confirmed && team==="甲"?[{id:"monitor",name:"自动跟踪样例",kind:"address",terms:["电池"]}]:[];
    if(url.pathname.endsWith("/pulse"))return {hours:Array(24).fill(4),week:200,sources:3,topics:[],ranking:[],latest:[]};
    if(url.pathname.endsWith("/stream")) return {items:[],more:false};
    if(url.pathname.endsWith("/sources")) return [{id:"s",name:team+"的内部信源",url:"https://example.org/"}];
    if(url.pathname.endsWith("/reports")) return [{id:"r",topic:team+"的专题"}];
    if(url.pathname.endsWith("/editions")) return [];
  });
  const web=await startWebServer(api);
  const browser=await chromium.launch({channel:"chromium"}).catch(async error=>{await web.stop();throw error;});
  t.after(async()=>{try{await browser.close();}finally{await web.stop();}});
  const page=await browser.newPage();page.setDefaultTimeout(15000);await visit(page,web.origin+"/team?view=mine");
  await page.getByLabel("账号").fill("user-a");await page.getByLabel("密码").fill("pass123");await page.getByRole("button",{name:"进入工作区"}).click();
  await expect(page.getByRole("heading",{name:"个人监测态势"})).toBeVisible();
  await expect(page.getByRole("group",{name:"情报范围"}).getByRole("link",{name:"全部动态"})).toHaveAttribute("href","/all");
  await expect(page.getByText("200条")).toBeVisible();
  await page.getByRole("link",{name:"信源挖掘",exact:true}).click();
  await expect(page.getByRole("heading",{name:"我的信源包"})).toBeVisible();
  await page.getByRole("button",{name:"发现信源",exact:true}).click();
  await expect(page.getByText("产业观察")).toBeVisible();
  await expect(page.getByRole("navigation",{name:"主导航"}).getByRole("link",{name:"信源挖掘"})).toHaveAttribute("aria-current","page");
  await page.setViewportSize({width:768,height:960});
  await expect(page.getByRole("navigation",{name:"主导航"}).getByRole("link",{name:"信源",exact:true})).toHaveAttribute("aria-current","page");
  await page.setViewportSize({width:1280,height:800});
  await page.getByLabel("搜索信源").fill("芯片");
  await page.getByRole("button",{name:"AI 发现信源"}).click();
  await expect(page.getByText("测试协会 · 尚未核验")).toBeVisible();
  await page.getByRole("button",{name:"填入检索词"}).click();
  await expect(page.getByLabel("搜索信源")).toHaveValue("测试协会 官网");
  assert.equal(trials+searches,0);
  await page.getByRole("button",{name:"核验元宝搜索"}).click();
  await expect(page.getByRole("button",{name:"确认并搜索一次"})).toBeDisabled();
  await page.getByRole("button",{name:"取消搜索"}).click();
  assert.equal(searches,0);
  await page.getByRole("button",{name:"核验元宝搜索"}).click();
  await page.getByRole("checkbox",{name:"我已核对搜索词，允许本次外部查询"}).check();
  await page.getByRole("button",{name:"确认并搜索一次"}).click();
  await expect(page.getByText("扩展结果 · 0")).toBeVisible();
  assert.equal(searches,1);assert.equal(trials,0);
  await page.getByRole("button",{name:"添加网址"}).click();
  await expect(page.getByLabel("信源地址")).toBeVisible();
  await page.getByLabel("信源地址").fill("https://example.org/feed");
  await page.getByText("提交信源地址").click();
  await expect(page.getByText(/等待管理员核验/)).toBeVisible();
  assert.equal(confirmed,false);
  assert.equal(trials,0);
  await page.getByRole("button",{name:"查看我的监测"}).click();
  await expect(page.getByRole("heading",{name:"我的监测"})).toBeVisible();
  await page.setViewportSize({width:375,height:812});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByRole("button",{name:"采集质量"}).click();
  await expect(page.getByText("主题缺口",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"查找补充来源"}).click();
  await expect(page.getByLabel("搜索信源")).toHaveValue("固态电池");
  await page.getByRole("button",{name:"核验中心"}).click();
  await expect(page.getByRole("button",{name:"进入试采"})).toHaveCount(0);
  await page.getByLabel("人工核对的官方网址").fill("https://example.org/news");
  await page.getByRole("button",{name:"通过核验"}).click();
  assert.equal(verified,false);
  await page.getByLabel("我已核对发布方、来源与使用范围").check();
  await page.getByRole("button",{name:"通过核验"}).click();
  await page.getByRole("button",{name:"进入试采"}).click();
  await expect(page.getByLabel("信源地址")).toHaveValue("https://example.org/news");
  assert.equal(trials,0);
  await page.getByRole("button",{name:"返回信源池"}).click();
  await page.getByRole("button",{name:"批量添加"}).click();
  await page.getByLabel("批量信源地址").fill("https://example.org\nhttps://example.org/\nhttps://example.org/b");
  await page.getByText("提交信源地址").click();
  await expect(page.getByText(/等待管理员核验/)).toBeVisible();
  assert.equal(trials,0);
  assert.equal(confirmed,false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByRole("button",{name:"查看我的监测"}).click();
  await page.getByRole("link",{name:"产业台账",exact:true}).click();
  await expect(page.getByText("宁德时代 · 投资建设")).toBeVisible();
  await page.getByRole("button",{name:/实体名录/}).click();
  await expect(page.getByText("原文写法 · CATL")).toBeVisible();
  await page.getByRole("button",{name:"查看相关事件"}).click();
  await expect(page.getByLabel("查找实体或别名")).toHaveValue("宁德时代");
  await expect(page.getByText(/标题摘录 · CATL/)).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByRole("link",{name:"知识档案",exact:true}).click();
  await page.getByRole("button",{name:"产业图谱"}).click();
  await expect(page.getByText("材料乙",{exact:false})).toBeVisible();
  await page.getByRole("link",{name:"算力 · 1 篇"}).click();
  await expect(page.getByText("材料乙",{exact:false})).toHaveCount(0);
  await page.getByRole("button",{name:"标记为跟进"}).click();
  await expect(page.getByText("已标记为跟进")).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByRole("link",{name:"研究报告",exact:true}).click();
  await expect(page.getByRole("checkbox",{name:"甲的内部信源"})).toBeVisible();
  await page.getByRole("button",{name:"退出团队"}).click();
  await expect(page.getByText("甲的专题")).toHaveCount(0);
  await page.getByLabel("账号").fill("user-b");await page.getByLabel("密码").fill("pass123");await page.getByRole("button",{name:"进入工作区"}).click();
  await expect(page.getByRole("button",{name:"乙的专题"})).toBeVisible();
  await expect(page.getByText("甲的内部信源")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"保存订阅"})).toHaveCount(0);
  await page.reload();await expect(page.getByRole("button",{name:"乙的专题"})).toBeVisible();
  await page.getByRole("button",{name:"退出团队"}).click();
  await page.reload();await expect(page.getByLabel("账号")).toBeVisible();
});

test("pack builder edits industry samples, supports no industry and verifies recommendations before saving",async t=>{
  let reviewed=false;
  const saved:Record<string,unknown>[]=[];
  const api=fakeApi(async(url,res,req)=>{
    const path=url.pathname;
    if(path==="/api/team/login")return {token:"test",account:{team:"测试组",name:"成员",role:"editor",budget:{remaining:100}}};
    if(path.endsWith("/pool"))return {sources:[{id:"s",name:"材料周报",industries:["新材料"],topics:["合金"],interval_minutes:30}],providers:{}};
    if(path.endsWith("/watches"))return [];
    if(path.endsWith("/packs")&&req.method==="GET")return {items:saved,news:[]};
    if(path.endsWith("/discovery"))return {candidates:[]};
    if(path.endsWith("/packs/recommend"))return [{id:"s",name:"材料周报",score:52,reason:"发文匹配 75 分（3/4）",entities:["合金"],examples:[],decision:"pending",review:"check"}];
    if(path.endsWith("/candidates/check/review")){reviewed=true;return {decision:"approved"};}
    if(path.endsWith("/packs")&&req.method==="POST"){
      let body="";for await(const chunk of req)body+=chunk;
      saved.push({...JSON.parse(body),id:"pack",version:1});return {id:"pack"};
    }
    if(path.endsWith("/pulse"))return {hours:Array(24).fill(0),week:0,sources:0,topics:[],ranking:[],latest:[]};
    if(path.endsWith("/stream"))return {items:[],more:false};
    if(path.endsWith("/industry"))return {summary:{entities:0,events:0},entities:[],events:[]};
  });
  const web=await startWebServer(api);
  const browser=await chromium.launch({channel:"chromium"}).catch(async error=>{await web.stop();throw error;});
  t.after(async()=>{try{await browser.close();}finally{await web.stop();}});
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  await visit(page,web.origin+"/team?view=sources");
  await page.getByLabel("账号",{exact:true}).fill("editor");
  await page.getByLabel("密码",{exact:true}).fill("example");
  await page.getByText("进入工作区").click();
  await page.getByLabel("搜索信源包和信源").fill("新材料");
  await page.getByRole("button",{name:"新材料 · 1 个信源"}).click();
  await page.getByRole("button",{name:"编辑为自定义包"}).click();
  await expect(page.getByLabel("主题词（选填）")).toHaveValue("合金");
  await page.getByRole("checkbox",{name:/材料周报/}).uncheck();
  await page.getByLabel("产业（选填）").fill("");
  await page.getByLabel("主题词（选填）").fill("钛合金，镁合金");
  await page.getByRole("button",{name:"历史匹配",exact:true}).click();
  await page.getByText("核验来源").click();
  assert.equal(reviewed,false);
  await page.getByText("已核对发布方和内容，确认通过").click();
  await page.getByText("加入草稿").click();
  assert.equal(reviewed,true);assert.equal(saved.length,0);
  await page.getByLabel("规则范围").selectOption("s");
  await page.getByLabel("自定义标签（选填）").fill("重点，材料");
  await page.getByLabel("单源策略").selectOption("stack");
  await page.getByRole("button",{name:/添加规则/}).click();
  await page.getByLabel("筛选字段").selectOption("summary");
  await page.getByLabel("命中逻辑").selectOption("exclude");
  await page.getByLabel("关键词，逗号分隔").fill("广告，促销");
  await page.getByText("保存信源包").click();
  await expect(page.getByText("包 · 新材料")).toBeVisible();
  assert.equal(saved[0]?.industry,null);
  assert.deepEqual(saved[0]?.terms,["钛合金","镁合金"]);
  assert.deepEqual(saved[0]?.sources,["s"]);
  assert.deepEqual(saved[0]?.settings,{overrides:[{id:"s",tags:["重点","材料"],mode:"stack",rules:[{field:"summary",mode:"exclude",words:["广告","促销"]}]}]});
});

test("GitHub lookup is local and demand submission is separate from activation",async t=>{
  const saved:Record<string,unknown>[]=[];
  const info={remote:["stars gte 500"],local:[],derived:[],unsupported:[]};
  const api=fakeApi(async(url,res,req)=>{
    const path=url.pathname;
    if(path.endsWith("/login"))return {token:"test",account:{team:"验收",name:"编辑",role:"editor",budget:{remaining:50}}};
    if(path.endsWith("/pool"))return {sources:[],providers:{}};
    if(path.endsWith("/watches"))return [];
    if(path.endsWith("/packs"))return {items:[],news:[]};
    if(path.endsWith("/collections/explain"))return info;
    if(path.endsWith("/collections/local")){
      let body="";for await(const chunk of req)body+=chunk;
      const data=JSON.parse(body);
      saved.push(data);
      return {examined:0,matched:0,samples:[],request:data.submit?{id:"req",state:"pending"}:undefined};
    }
    if(path.endsWith("/pulse"))return {hours:Array(24).fill(0),week:0,sources:0,topics:[],ranking:[],latest:[]};
    if(path.endsWith("/stream"))return {items:[],more:false};
    if(path.endsWith("/industry"))return {summary:{entities:0,events:0},entities:[],events:[]};
  });
  const web=await startWebServer(api);
  const browser=await chromium.launch({channel:"chromium"});
  t.after(async()=>{await browser.close();await web.stop();});
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  await visit(page,web.origin+"/team?view=sources");
  await page.getByLabel("账号",{exact:true}).fill("editor");
  await page.getByLabel("密码",{exact:true}).fill("example");
  await page.getByText("进入工作区").click();
  await page.getByLabel("信源包名称",{exact:true}).fill("GitHub 查询");
  await page.getByRole("button",{name:"论文与开源项目"}).click();
  await page.getByRole("button",{name:"GitHub 项目"}).click();
  await page.getByLabel("Stars 至少").fill("500");
  await page.getByText("检索本地数据").click();
  await expect(page.getByText("本地暂无该渠道的结构化记录")).toBeVisible();
  assert.equal(saved[0].submit,false);
  await page.getByText("提交补充采集需求").click();
  await expect(page.getByText("需求已提交，等待核验")).toBeVisible();
  assert.equal(saved[1].submit,true);
  assert.deepEqual(saved[0].spec,saved[1].spec);
});

test("scheduled monitoring previews a pack, pauses, resumes silently and optionally opens a review",async t=>{
  const now=new Date().toISOString();
  let created=false,paused=false;
  const reviews:boolean[]=[];
  const issue={id:"first",pack_id:"pack",pack_name:"研究动态",pack_version:1,initial:true,from_time:now,until_time:now,unread:false,hits:1};
  const api=fakeApi(async({pathname:path},res,req)=>{
    if(path.endsWith("/login"))return {token:"test",account:{team:"测试组",name:"编辑",role:"editor",budget:{remaining:100}}};
    if(path.endsWith("/pool"))return {sources:[],providers:{}};
    if(path.endsWith("/watches"))return [];
    if(path.endsWith("/packs"))return {items:[{id:"pack",version:1,name:"研究动态",terms:[],sources:["s"],watches:[],articles:[]}],news:[]};
    if(path.endsWith("/deliveries"))return {tasks:created?[{pack_id:"pack",paused,due:now}]:[],editions:created?[issue,...reviews.includes(true)?[{...issue,id:"review",initial:false,review:true}]:[]]:[]};
    if(path.endsWith("/deliveries/pack/preview"))return {hits:1,samples:["示例公告预览"]};
    if(path.endsWith("/deliveries/pack")){
      let body="";for await(const chunk of req)body+=chunk;
      const data=JSON.parse(body);
      if(req.method==="POST"){created=true;return {id:"first"};}
      paused=data.paused;
      if(!paused)reviews.push(data.review);
      return {paused,edition:data.review?"review":undefined};
    }
    if(path.endsWith("/read"))return {};
    if(path.includes("/editions/"))return [{title:path.endsWith("/review")?"停更期间公告":"首期公告",url:"https://example.org/1",source:"新闻",published:now}];
    return {};
  });
  const web=await startWebServer(api);
  const browser=await chromium.launch({channel:"chromium"}).catch(async error=>{await web.stop();throw error;});
  t.after(async()=>{try{await browser.close();}finally{await web.stop();}});
  const page=await browser.newPage();
  page.setDefaultTimeout(7000);
  await visit(page,web.origin+"/team?view=monitor");
  await page.getByLabel("账号",{exact:true}).fill("editor");
  await page.getByLabel("密码",{exact:true}).fill("example");
  await page.getByText("进入工作区").click();
  await expect(page.getByLabel("首期回看")).toHaveValue("7");
  const click=(name:string)=>page.getByRole("button",{name,exact:true}).click();
  await click("预览首期");
  await expect(page.getByText("示例公告预览")).toBeVisible();
  assert.equal(created,false);
  await click("确认创建");
  await expect(page.getByText("首期公告")).toBeVisible();
  await click("暂停");await click("唤醒");
  await click("暂停");await click("回看并唤醒");
  await expect(page.getByText("停更期间公告")).toBeVisible();
  assert.deepEqual(reviews,[false,true]);
});

test("workspace search keeps four result columns and filters isolated from the underlying draft",async t=>{
  let terms=["技术"];
  const api=fakeApi(async({pathname:path},res,req)=>{
    if(path.endsWith("/login"))return {token:"test",account:{team:"测试",name:"用户",role:"editor",budget:{remaining:10}}};
    if(path.endsWith("/pool"))return {sources:[],providers:{}};
    if(path.endsWith("/packs"))return {items:[],news:[],featured:[]};
    if(path.endsWith("/search/history")){
      if(req.method==="POST"){
        let body="";for await(const chunk of req)body+=chunk;
        const action=JSON.parse(body);
        terms=action.clear?[]:terms.filter(t=>t!==action.remove);
      }
      return terms;
    }
    if(path.endsWith("/search")){
      let body="";for await(const chunk of req)body+=chunk;
      const query=JSON.parse(body);
      if(query.section==="all")terms=[query.q,...terms.filter(t=>t!==query.q)];
      const row={title:"数据中心更新",url:"https://example.org/news",summary:"技术进展",source:"研究动态"};
      return {news:{items:query.scope==="mine"?[]:[row],total:query.scope==="mine"?0:1,sources:["研究动态"]},
        knowledge:{items:[{...row,title:"数据中心知识条目",key:"doc"}],total:1,libs:[]},
        market:{packs:[{title:"数据包",key:"sample",tags:["科技"]}],sources:[{title:"数据机构",tags:["产业"],id:"s"}]}};
    }
    return [];
  });
  const web=await startWebServer(api);
  const browser=await chromium.launch({channel:"chromium"}).catch(async error=>{await web.stop();throw error;});
  t.after(async()=>{try{await browser.close();}finally{await web.stop();}});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  await visit(page,web.origin+"/team?view=sources");
  await page.getByLabel("账号",{exact:true}).fill("editor");await page.getByLabel("密码",{exact:true}).fill("example");
  await page.getByText("进入工作区").click();
  const draft=page.getByLabel("信源包名称",{exact:true});
  await draft.fill("未保存的草稿");
  await page.getByRole("button",{name:"全站搜索"}).click();
  await page.getByLabel("全站关键词").fill("数据");await page.getByLabel("全站关键词").press("Enter");
  await expect(page.locator(".ws-column")).toHaveCount(4);
  await page.getByLabel("资讯范围").selectOption("mine");
  await expect(page.getByText("无结果，请修改关键词")).toBeVisible();
  await page.getByText("数据中心知识条目").click();
  await expect(page.getByText("技术进展")).toBeVisible();
  await page.getByText("返回结果").click();
  await expect(page.getByLabel("资讯范围")).toHaveValue("mine");
  await page.setViewportSize({width:375,height:812});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByText("关闭搜索").click();
  const reopen=()=>page.getByRole("button",{name:"全站搜索"}).click();
  await reopen();
  await page.getByRole("button",{name:"删除搜索词 技术"}).click();
  await expect(page.getByRole("button",{name:"删除搜索词 技术"})).toHaveCount(0);
  await page.getByRole("button",{name:"数据",exact:true}).click();
  await expect(page.getByLabel("资讯范围")).toHaveValue("all");
  await page.getByText("关闭搜索").click();
  await reopen();await page.getByText("清空记录").click();
  await expect(page.getByLabel("最近搜索")).toHaveCount(0);
  await page.getByText("关闭搜索").click();
  await expect(draft).toHaveValue("未保存的草稿");
});

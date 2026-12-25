import "./setup.ts";
import assert from "node:assert/strict";
import { test,after } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp,rm } from "node:fs/promises";
import { monitorAvailability, relayPost } from "@aihot/backend/providers/private-relay";
import { connectors } from "@aihot/backend/teams/discovery";
import { closeDb } from "@aihot/backend/db";
after(closeDb);

test("relay bindings are opt-in per team and cannot choose arbitrary private targets",()=>{
  const before=process.env.WEKNORA_TEAM_BINDINGS;
  process.env.WEKNORA_TEAM_BINDINGS=JSON.stringify({
    one:{origin:"relay",kb:"example",key:"fixture"},
    bad:{origin:"relay",kb:"../admin",key:"fixture"},
    file:{origin:"file:///tmp/untrusted",kb:"example",key:"fixture"}
  });
  try {
    assert.equal(connectors("one").weknora,true);
    for (const team of ["other","bad","file"]) assert.equal(connectors(team).weknora,false);
    assert.throws(()=>relayPost({service:"knowledge",kb:"../admin"},"test","{}",3000));
  } finally {
    if (before===undefined) delete process.env.WEKNORA_TEAM_BINDINGS;
    else process.env.WEKNORA_TEAM_BINDINGS=before;
  }
});

test("local model and knowledge relay enforce separate paths, credentials and response limits",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"th-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  let hits=0;
  const server=createServer((req,res)=>{
    ++hits;
    const knowledge=req.url?.endsWith("/hybrid-search");
    assert.equal(req.method,"POST");
    assert.equal(req.url,knowledge?"/api/v1/knowledge-bases/demo/hybrid-search":"/v1/chat/completions");
    assert.equal(req.headers.authorization,knowledge?undefined:"Bearer test");
    assert.equal(req.headers["x-api-key"],knowledge?"test":undefined);
    if(hits===3)res.writeHead(307,{location:"http://example.invalid"});
    res.end(hits===4?"y".repeat(2_000_001):"ok");
  });
  const path=join(dir,"mock.sock");
  server.listen(path);
  await once(server,"listening");
  t.after(()=>{server.close();});
  const call=(target:Parameters<typeof relayPost>[0])=>relayPost(target,"test","{}",2500,path);
  assert.equal(await (await call({service:"knowledge",kb:"demo"})).text(),"ok");
  assert.equal(await (await call({service:"model"})).text(),"ok");
  await assert.rejects(call({service:"model"}),/redirect/);
  await assert.rejects(call({service:"model"}),/too large/);
  assert.equal(hits,4);
});

test("monitor preflight never sends content or accepts a replacement model",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"th-model-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const path=join(dir,"mock.sock");
  const server=createServer((req,res)=>{
    assert.equal(req.url,"/v1/models");
    assert.equal(req.method,"GET");
    assert.equal(req.headers["content-length"],"0");
    assert.equal(req.headers["x-api-key"],undefined);
    switch(req.headers.authorization){
      case "Bearer ok":res.end(JSON.stringify({data:[{id:"local-v2"},{id:"local"}]}));break;
      case "Bearer changed":res.end(JSON.stringify({data:[{id:"local-v2"}]}));break;
      case "Bearer html":res.end("<html>login</html>");break;
      case "Bearer redirect":res.writeHead(302,{location:"http://example.invalid"});res.end();break;
      default:res.writeHead(401);res.end("private credentials");
    }
  });
  server.listen(path);
  await once(server,"listening");
  t.after(()=>{server.close();});
  const check=(key:string)=>monitorAvailability("local",key,2000,path);
  assert.deepEqual(await check("ok"),{state:"available"});
  assert.deepEqual(await check("changed"),{state:"missing",count:1});
  assert.deepEqual(await check("html"),{state:"invalid_catalog"});
  assert.deepEqual(await check("invalid"),{state:"http",status:401});
  assert.deepEqual(await check("redirect"),{state:"unreachable"});
  assert.deepEqual(await monitorAvailability("local","test",200,path+".offline"),{state:"unreachable"});
});

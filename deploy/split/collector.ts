// Stateless public HTTP executor. Run in a separate container with no DB, model or user credentials.
import {executor,keyStore} from "./firecrawl.ts";
import {createServer} from "node:http";
import {timingSafeEqual} from "node:crypto";
import {z} from "zod";
import {guardedFetch} from "../../packages/backend/src/lib/http-fetch.ts";

const token=process.env.EDGE_KEY;
if(!token||token.length!==64||process.env.COLLECTION_EDGE_URL||process.env.ALLOW_PRIVATE_NETWORK_FETCH==="true")
  throw new Error("Invalid collector configuration");
const secret=Buffer.from("Bearer "+token);
const input=z.object({
  url:z.string().url().max(12288),
  method:z.enum(["GET","HEAD"]),
  headers:z.record(z.string(),z.string().max(4096)),
  maxBytes:z.int().min(1).max(32*1024*1024),
  maxRedirects:z.int().min(0).max(10),
  truncate:z.boolean(),sameOrigin:z.boolean(),timeoutMs:z.int().min(1).max(90000)
}).strict();
const allowed=new Set(["accept","accept-language","accept-encoding","user-agent","cache-control","if-modified-since","if-none-match","range","if-range"]);
const render=process.env.FIRECRAWL_ENABLED==="true"?executor(
  keyStore("/run/firecrawl/registry.json","/var/lib/firecrawl/rejected"),
  (process.env.FIRECRAWL_HOSTS??"").split(",").map(h=>h.trim()).filter(Boolean)):null;
let active=0;
const server=createServer(async(req,res)=>{
  const key=Buffer.from(req.headers.authorization??"");
  if(key.length!==secret.length||!timingSafeEqual(key,secret)){res.writeHead(403).end();return;}
  if(req.method!=="POST"||req.url!=="/internal/techinhot/collect"){res.writeHead(404).end();return;}
  if(active>=16){res.writeHead(503).end();return;}
  active++;
  try{
    let raw="";
    for await(const chunk of req){raw+=chunk;if(raw.length>49152){res.writeHead(413).end();return;}}
    const parsed=JSON.parse(raw);
    if(parsed.tool==="firecrawl"){
      if(!render){res.writeHead(503).end();return;}
      const {url}=z.object({tool:z.literal("firecrawl"),url:z.string().url().max(2048)}).strict().parse(parsed);
      const {status,...result}=await render(url);
      const body=Buffer.from(JSON.stringify(result)).toString("base64");
      res.writeHead(200,{"content-type":"application/json","cache-control":"no-store"});
      res.end(JSON.stringify({status,url,headers:{"content-type":"application/json"},truncated:false,body}));
      console.log(JSON.stringify({kind:"firecrawl",host:new URL(url).hostname,status}));
      return;
    }
    const q=input.parse(parsed),url=new URL(q.url);
    if(url.username||url.password||!["http:","https:"].includes(url.protocol)||url.port||
      Object.keys(q.headers).some(k=>!allowed.has(k.toLowerCase()))){res.writeHead(400).end();return;}
    const result=await guardedFetch(q.url,{method:q.method,headers:q.headers,maxBytes:q.maxBytes,maxRedirects:q.maxRedirects,
      timeoutMs:q.timeoutMs,truncate:q.truncate,redirectPolicy:q.sameOrigin?"same-origin":undefined});
    const headers=Object.fromEntries([...result.headers].filter(([k])=>!["set-cookie","authorization","proxy-authorization"].includes(k)));
    res.writeHead(200,{"content-type":"application/json","cache-control":"no-store"});
    res.end(JSON.stringify({status:result.status,url:result.url,headers,truncated:result.truncated,body:result.body.toString("base64")}));
    console.log(JSON.stringify({kind:"public-fetch",host:url.hostname,status:result.status,bytes:result.body.length}));
  }catch(e){
    res.writeHead(e instanceof z.ZodError?400:502).end();
  }finally{active--;}
});
server.requestTimeout=100000;
server.listen(13103,"0.0.0.0");

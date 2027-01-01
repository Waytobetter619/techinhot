// Only the overseas executor sees the key registry. A single process owns the rejection journal.
import {readFileSync,appendFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {guardedFetch} from "../../packages/backend/src/lib/http-fetch.ts";
import {assertPublicUrl} from "../../packages/backend/src/lib/url.ts";

const digest=(key:string)=>createHash("sha256").update(key).digest("hex");
export function keyStore(registry:string,journal:string){
  const invalid=new Set<string>();
  try{
    for(const line of readFileSync(journal,"utf8").split("\n"))if(line)invalid.add(line);
  }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw new Error("Credential state unavailable");}
  return {
    current(){
      const keys:unknown=JSON.parse(readFileSync(registry,"utf8"));
      if(!Array.isArray(keys)||!keys.every(k=>typeof k==="string"&&/^fc-[a-zA-Z0-9_-]{32}$/.test(k)))
        throw new Error("Invalid credential registry");
      return keys.find(k=>!invalid.has(digest(k))) as string|undefined;
    },
    reject(key:string){
      const id=digest(key);
      if(invalid.has(id))return;
      appendFileSync(journal,id+"\n",{mode:0o600,flush:true});
      invalid.add(id);
    }
  };
}

const send=async(url:string,key:string)=>guardedFetch("https://api.firecrawl.dev/v2/scrape",{
  method:"POST",route:"direct",maxRedirects:0,timeoutMs:48000,maxBytes:3*1024*1024,
  headers:{"content-type":"application/json",authorization:"Bearer "+key},
  body:JSON.stringify({url,formats:["markdown"],onlyMainContent:true,proxy:"basic",
    maxAge:0,storeInCache:false,timeout:40000})
});

export function executor(store:ReturnType<typeof keyStore>,hosts:string[],request=send,check=assertPublicUrl){
  let pauseUntil=0;
  return async (input:string)=>{
    const url=new URL(input);
    if(url.protocol!=="https:"||url.port||url.username||url.password||url.search||url.hash||
      !hosts.includes(url.hostname)||url.href!==input)throw new Error("Not an approved public article");
    await check(input);
    if(Date.now()<pauseUntil)return {status:429};
    const key=store.current();
    if(!key)return {status:503};
    const response=await request(input,key);
    const {status}=response;
    // Never relay authentication headers, provider error text or arbitrary response fields.
    if(status===401){
      store.reject(key);
      return {status,another:!!store.current()};
    }
    if(status===429||status===402){
      const seconds=Number(response.headers.get("retry-after"));
      pauseUntil=Date.now()+1000*Math.max(status===402?900:60,Number.isFinite(seconds)?seconds:0);
    }
    if(status!==200)return {status};
    const {data,success}=JSON.parse(response.text());
    const md=data?.markdown,meta=data?.metadata;
    if(success!==true||typeof md!=="string"||md.length>1500000||md.includes(key)||
      meta?.statusCode!==200||meta?.sourceURL!==input||
      (meta.url&&new URL(meta.url).origin!==url.origin))return {status:200};
    return {status,markdown:md,title:typeof meta.title==="string"&&!meta.title.includes(key)?meta.title.slice(0,300):"",
      credits:Number.isFinite(meta.creditsUsed)?meta.creditsUsed:null};
  };
}

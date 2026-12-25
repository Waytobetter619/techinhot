import { request } from "node:http";

// Only these two fixed worker-side sockets are accepted. Neither a user-submitted URL
// nor a redirect can select a host, port, filesystem path or second endpoint.
type Destination = { service:"model" } | { service:"knowledge"; kb:string };

export function relayPost(target:Destination, key:string, body:string, timeoutMs:number, testSocket?:string):Promise<Response> {
  const model = target.service === "model";
  if (!model && !/^[A-Za-z0-9_-]+$/.test(target.kb)) throw new Error("Invalid knowledge base");
  const path = model ? "/v1/chat/completions" : "/api/v1/knowledge-bases/"+target.kb+"/hybrid-search";
  return send(model,key,path,"POST",body,timeoutMs,testSocket);
}

// A model endpoint can be repointed while both its address and key still work.
// Check the fixed catalog without user content. Never select another advertised ID.
export async function monitorAvailability(model:string,key:string,timeoutMs:number,testSocket?:string) {
  try {
    const res=await send(true,key,"/v1/models","GET","",Math.min(5000,timeoutMs),testSocket);
    if(!res.ok)return {state:"http",status:res.status} as const;
    const catalog=await res.json();
    if(!catalog||typeof catalog!=="object"||!("data" in catalog)||!Array.isArray(catalog.data))return {state:"invalid_catalog"} as const;
    const ids:string[]=catalog.data.flatMap((row:unknown)=>
      row&&typeof row==="object"&&"id" in row&&typeof row.id==="string"?[row.id]:[]);
    return ids.includes(model)?{state:"available"} as const:{state:"missing",count:ids.length} as const;
  } catch(error) {
    if(error instanceof SyntaxError)return {state:"invalid_catalog"} as const;
    return {state:"unreachable"} as const;
  }
}

export function manualRequest(kb:string,key:string,marker:string,op:"find"|"create"|"update"|"remove",
  id:string,body:string,testSocket?:string) {
  if(!/^[\w-]+$/.test(kb) || !/^THK[a-f0-9]{32}$/.test(marker) ||
    ((op==="update"||op==="remove") && !/^[\w-]+$/.test(id)))throw new Error("Invalid knowledge target");
  const base="/api/v1/knowledge-bases/"+kb+"/knowledge";
  const [method,path]=op==="find"?["GET",base+"?source=manual&keyword="+marker]:
    op==="create"?["POST",base+"/manual"]:op==="update"?["PUT","/api/v1/knowledge/manual/"+id]:
    ["DELETE","/api/v1/knowledge/"+id];
  return send(false,key,path,method,body,12000,testSocket);
}

function send(model:boolean,key:string,path:string,method:string,body:string,timeoutMs:number,testSocket?:string):Promise<Response> {
  const headers = model ? { authorization:"Bearer "+key } : { "X-API-Key":key };
  return new Promise((resolve,reject)=>{
    const req=request({
      socketPath:testSocket ?? (model?"/run/techinhot-private/model.sock":"/run/techinhot-private/knowledge.sock"),
      agent:false, method, path, signal:AbortSignal.timeout(timeoutMs),
      headers:{...headers,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}
    }, res=>{
      res.on("error",reject);
      const status=res.statusCode ?? 502;
      if (status>=300 && status<400) {
        res.destroy();
        reject(new Error("Private relay refused a redirect"));
        return;
      }
      const parts:Buffer[]=[];
      let bytes=0;
      res.on("data",(chunk:Buffer)=>{
        bytes+=chunk.length;
        if(bytes>2_000_000) res.destroy(new Error("Private relay response too large"));
        else parts.push(chunk);
      });
      res.on("end",()=>{
        if(!res.complete || status===204 || status===205) {
          reject(new Error("Missing private relay response"));
          return;
        }
        resolve(new Response(Buffer.concat(parts),{status}));
      });
    });
    req.on("error",reject);
    req.end(body);
  });
}

import { request } from "node:http";

// Only these two fixed worker-side sockets are accepted. Neither a user-submitted URL
// nor a redirect can select a host, port, filesystem path or second endpoint.
type Destination = { service:"model" } | { service:"knowledge"; kb:string };

export function relayPost(target:Destination, key:string, body:string, timeoutMs:number, testSocket?:string):Promise<Response> {
  const model = target.service === "model";
  if (!model && !/^[A-Za-z0-9_-]+$/.test(target.kb)) throw new Error("Invalid knowledge base");
  const path = model ? "/v1/chat/completions" : "/api/v1/knowledge-bases/"+target.kb+"/hybrid-search";
  const headers = model ? { authorization:"Bearer "+key } : { "X-API-Key":key };
  return new Promise((resolve,reject)=>{
    const req=request({
      socketPath:testSocket ?? (model?"/run/techinhot-private/model.sock":"/run/techinhot-private/knowledge.sock"),
      agent:false, method:"POST", path, signal:AbortSignal.timeout(timeoutMs),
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

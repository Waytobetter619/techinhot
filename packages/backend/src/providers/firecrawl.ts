import {sql} from "../db.ts";
import {firecrawlPage} from "../lib/http-fetch.ts";
import {assertPageContent} from "../lib/page-content.ts";
import {assertAccepted,paidRequest,ProviderRejectedError} from "./receipts.ts";

export function eligibleArticle(input:string){
  if(process.env.COLLECT_ENABLED!=="true"||process.env.FIRECRAWL_ENABLED!=="true"||!process.env.COLLECTION_EDGE_URL)return false;
  const url=new URL(input);
  return url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&input.length<=2048&&
    (process.env.FIRECRAWL_HOSTS??"").split(",").some(host=>host.trim()===url.hostname);
}

// The edge alone holds keys. Each billable attempt must pass the shared receipt budget.
export async function firecrawlRead(url:string,subject:string,read=firecrawlPage):Promise<string|null>{
  if(!eligibleArticle(url))return null;
  await sql`INSERT INTO budgets(service,per_minute,per_hour,per_day,note)
    VALUES ('firecrawl',3,20,100,'海外公开文章正文补采，按尝试计数，共享预算')
    ON CONFLICT(service) DO NOTHING`;
  const hour=new Date().toISOString().slice(0,13);
  for(let attempt=0;attempt<2;attempt++){
    let another=false;
    try{
      const receipt=await paidRequest({service:"firecrawl",purpose:"body_fallback",subject,
        identity:{url,hour},requestSummary:{host:new URL(url).hostname,hour}},async()=>{
        const response=await read(url);
        const page=JSON.parse(response.text());
        another=response.status===401&&page.another===true;
        assertAccepted("firecrawl",response.status,"");
        const {title,markdown,credits}=page;
        return {response:{title,markdown},usage:{bytes:response.body.length,credits:credits??null}};
      });
      const {title,markdown}=receipt.response as {title?:string;markdown?:string};
      if(!markdown)return null;
      assertPageContent(title??"",markdown);
      return markdown;
    }catch(error){
      if(!another||!(error instanceof ProviderRejectedError)||error.status!==401||attempt===1)throw error;
    }
  }
  return null;
}

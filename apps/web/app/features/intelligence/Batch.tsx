import {useState} from "react";
import {Button,Card,request} from "./ui";
import {SubmitSources} from "./PackTools";

export function Batch({token,done}:{token:string;done:()=>void}){
  const [error,fail]=useState("");
  async function exportUrls(){
    try{
      const data=await request<{url:string}[]>(token,"/watch-addresses");
      if(!data.length){fail("还没有已关注的个人网址");return;}
      const file=URL.createObjectURL(new Blob([data.map(d=>d.url).join("\n")],{type:"text/plain"}));
      const link=document.createElement("a");link.href=file;link.download="personal-sources.txt";link.click();
      setTimeout(()=>URL.revokeObjectURL(file),1000);
    }catch(e){fail((e as Error).message);}
  }
  return <Card title="批量添加信源">
    <SubmitSources token={token} initial="" batch select={id=>request(token,"/watches","POST",{kind:"source",value:id}).then(done).catch(e=>fail(e.message))}/>
    {error&&<p role="alert">{error}</p>}
    <div className="th-row"><Button onClick={exportUrls}>导出关注地址</Button><Button onClick={done}>查看我的监测</Button></div>
  </Card>;
}

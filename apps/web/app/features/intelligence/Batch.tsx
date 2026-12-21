import {useEffect,useRef,useState} from "react";
import {Button,Card,Input,request} from "./ui";
import type {Trial} from "./Discover";

type Entry={url:string;message:string;id?:string;trial?:Trial;selected?:boolean;done?:boolean};

export function Batch({token,done}:{token:string;done:()=>void}){
  const [text,addresses]=useState(""),[intent,describe]=useState(""),[error,fail]=useState("");
  const [entries,set]=useState<Entry[]>([]),[busy,lock]=useState(false);
  const active=useRef(false);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  function update(url:string,patch:Partial<Entry>){
    set(rows=>rows.map(row=>row.url===url?{...row,...patch}:row));
  }
  async function exportUrls(){
    try{
      const data=await request<{url:string}[]>(token,"/watch-addresses");
      if(!data.length){fail("还没有已关注的个人网址");return;}
      const file=URL.createObjectURL(new Blob([data.map(d=>d.url).join("\n")],{type:"text/plain"}));
      const link=document.createElement("a");link.href=file;link.download="personal-sources.txt";link.click();
      setTimeout(()=>URL.revokeObjectURL(file),1000);
    }catch(e){fail((e as Error).message);}
  }
  async function run(){
    fail("");set([]);
    const urls=new Set<string>();
    for(const raw of text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)){
      const u=URL.parse(raw);
      if(!u||u.protocol!=="https:"||u.username||u.password||u.hash||u.href.length>2048){
        fail("请检查第 "+(text.split(/\r?\n/).findIndex(line=>line.trim()===raw)+1)+" 行，只支持无凭据和锚点的公开 HTTPS 地址。");return;
      }
      urls.add(u.href);
    }
    if(!urls.size||urls.size>20){fail("每批请提交 1 到 20 个不同地址。");return;}
    lock(true);set([...urls].map(url=>({url,message:"等待试采"})));
    // Use the same member queue, budgets and expiring job receipts as a single trial.
    for(const url of urls){
      if(!active.current)return;
      update(url,{message:"正在试采…"});
      try{
        const {id}=await request<{id:string}>(token,"/investigations","POST",{kind:"preview",url,intent});
        for(let n=0;active.current;n++){
          const r=await request<{state:string;result:Trial}>(token,"/investigations/"+id);
          if(r.state==="completed"&&r.result){
            update(url,{id,trial:r.result,message:r.result.matched?"待核对":r.result.clarification||"没有匹配样本"});
            break;
          }
          if(!["created","active","retry"].includes(r.state)||n>=149)throw new Error("试采失败，请检查网址或额度");
          await new Promise(resolve=>setTimeout(resolve,1800));
        }
      }catch(e){update(url,{message:(e as Error).message});}
    }
    lock(false);
  }
  const chosen=entries.filter(r=>r.selected&&!r.done&&r.trial?.matched);
  async function confirm(){
    lock(true);
    for(const row of chosen){
      if(!active.current)return;
      try{
        await request(token,"/investigations/"+row.id+"/confirm","POST");
        update(row.url,{done:true,selected:false,message:"已关注"});
      }catch(e){update(row.url,{message:(e as Error).message});}
    }
    lock(false);
  }
  return <>
    <Card title="每行一个公开网址">
      <textarea aria-label="批量信源地址" rows={5} className="ti-input th-urls" maxLength={42000}
        placeholder="https://…" disabled={busy} value={text} onChange={e=>{addresses(e.target.value);set([]);}}/>
      <div className="th-row">
        <label>导入地址 TXT <input type="file" disabled={busy} accept=".txt,text/plain" onChange={async e=>{
          const f=e.target.files?.[0];if(!f)return;
          if(f.size>126000){fail("文件太大，请分批导入");return;}
          addresses(await f.text());set([]);fail("");
        }}/></label>
        <Button variant="text" disabled={busy} onClick={exportUrls}>导出个人采集地址</Button>
      </div>
      <Input aria-label="统一需求" value={intent} disabled={busy} maxLength={300}
        placeholder="统一需求（选填），如只看量产，排除招聘" onChange={e=>{describe(e.target.value);set([]);}}/>
      <small>每批最多 20 个地址，重复项合并。请勿提交密钥。逐项试采可能使用团队模型额度，样本 30 分钟内有效。导出仅含个人采集地址，请妥善保管。</small>
      {error&&<p role="alert">{error}</p>}
      <Button variant="primary" icon="sparkle" disabled={busy||!text.trim()} onClick={run}>开始批量试采</Button>
    </Card>
    {entries.length>0&&<Card title={"核对样本 · "+entries.length+" 个地址"}>
      {entries.map(r=><div className="th-entry th-stack" key={r.url}>
        <div className="th-row"><strong className="th-grow">{r.trial?.name}</strong><span role="status">{r.message}</span></div>
        <small>{r.url}</small>
        {r.trial&&<>
          <p>{r.trial.recommendation} · 检查 {r.trial.count} 条 · 符合 {r.trial.matched} 条</p>
          <small>包含 {(r.trial.filter??r.trial.plan)?.include.join("、")||"全部"} · 排除 {(r.trial.filter??r.trial.plan)?.exclude.join("、")||"无"}</small>
          {r.trial.samples.map((s,i)=><a key={i} className="ti-link" href={s.url??undefined} target="_blank" rel="noreferrer">{s.title}</a>)}
          {r.trial.matched>0&&!r.done&&<label><input type="checkbox" checked={!!r.selected}
            onChange={e=>update(r.url,{selected:e.target.checked})} disabled={busy}/> 已核对，关注此来源</label>}
        </>}
      </div>)}
      <div className="th-row"><Button disabled={busy||!chosen.length} variant="primary" onClick={confirm}>确认关注所选 {chosen.length} 项</Button>
        {entries.some(r=>r.done)&&<Button disabled={busy} onClick={done}>查看我的监测</Button>}</div>
    </Card>}
  </>;
}

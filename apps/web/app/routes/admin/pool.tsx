import { useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/pool";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { AdminPage } from "../../features/admin/ui";
import { Button,Input,SourceFilter,filterSources,type Source } from "../../features/intelligence/ui";

export async function loader({request}:Route.LoaderArgs) {
  return adminGet<Source[]>(request,"/api/admin/pool");
}
export default function Pool({loaderData:sources}:Route.ComponentProps) {
  const {run,busy}=useAdminAction();
  const [query,search]=useState(""),[page,go]=useState(0);
  const filtered=sources.filter(s=>filterSources(s,query));
  const split=(value:FormDataEntryValue|null)=>String(value??"").split(/[,，、]/).map(s=>s.trim()).filter(Boolean);
  return <AdminPage title="信源池与标签" actions={<Link to="/admin/source-hub">信源中心</Link>}>
    <div className="ti-app th-work th-stack">
      <div className="th-row"><div className="th-grow"><Input placeholder="搜索信源、产业或主题词" aria-label="筛选信源" value={query} onChange={e=>{search(e.target.value);go(0);}}/></div>
        <Link className="ti-btn ti-btn--primary" to="/admin/sources/new">添加公共信源</Link></div>
      <p>共 {filtered.length} 个来源。标签用逗号分隔，启用且参与编辑的来源可供成员订阅。标签调整会同步更新匹配结果。</p>
      <SourceFilter sources={filtered.slice(page*24,page*24+24)} onPick={s=>
        <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
          void run("PATCH","/api/admin/pool",{id:s.id,industries:split(f.get("industries")),topics:split(f.get("topics"))},{success:"标签已更新"});}}>
          <label>产业<Input name="industries" defaultValue={s.industries.join("，")}/></label>
          <label>主题词<Input name="topics" defaultValue={s.topics.join("，")}/></label>
          <div className="th-row"><Button variant="primary" type="submit" disabled={busy}>保存标签</Button>
            <Link className="ti-link" to={"/admin/sources/"+encodeURIComponent(s.id)}>{s.enabled && s.participation_mode==="editorial"?"管理采集":"未开放 · 管理"}</Link></div>
        </form>}/>
      <div className="th-row"><Button disabled={!page} onClick={()=>go(page-1)}>上一页</Button>{page+1}
        <Button disabled={(page+1)*24>=filtered.length} onClick={()=>go(page+1)}>下一页</Button></div>
    </div></AdminPage>;
}

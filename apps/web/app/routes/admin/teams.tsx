import {useState} from "react";
import {Link} from "react-router";
import type {Route} from "./+types/teams";
import {adminGet} from "../../lib/admin.server";
import {useAdminAction} from "../../features/admin/action";
import {AdminPage,Button,Card,Input} from "../../features/admin/ui";

type Team={id:string;name:string;monthly_tokens:number};
type Member={id:string;name:string;username:string|null;role:string;revoked_at:string|null};
export async function loader({request}:Route.LoaderArgs) {
  const teams=await adminGet<Team[]>(request,"/api/admin/teams");
  const selected=teams.find(t=>t.id===new URL(request.url).searchParams.get("id")) ?? teams[0];
  const members=selected ? await adminGet<Member[]>(request,"/api/admin/teams/"+selected.id+"/members") : [];
  return {teams,selected,members};
}

function Members({team,members}:{team:Team;members:Member[]}) {
  const {run,busy}=useAdminAction(),[resetting,setResetting]=useState<string|null>(null),[notice,setNotice]=useState("");
  const path="/api/admin/teams/"+team.id;
  return <Card title={team.name}><form onSubmit={e=>{e.preventDefault();void run("PATCH",path,{monthly_tokens:Number(new FormData(e.currentTarget).get("limit"))});}}>
    <label>每月 Token 额度 <Input name="limit" type="number" defaultValue={team.monthly_tokens} min="0" required/></label>
    <Button type="submit" disabled={busy}>调整额度</Button></form>
    {members.map(m=><div key={m.id} className="my-2">
      <p>{m.name}{m.username?`（@${m.username}）`:"（未设账号）"} · {m.role==="editor"?"可编辑":"只读"} · {m.revoked_at?"已停用":<>
        <Button disabled={busy} onClick={()=>setResetting(resetting===m.id?null:m.id)}>重置密码</Button>{" "}
        <Button disabled={busy} onClick={()=>void run("DELETE",path+"/members/"+m.id)}>停用账号</Button>
      </>}</p>
      {resetting===m.id && <form onSubmit={async e=>{e.preventDefault();const pw=String(new FormData(e.currentTarget).get("password") ?? "");
        const res=await run("PATCH",path+"/members/"+m.id,{password:pw,...(!m.username?{username:new FormData(e.currentTarget).get("username")}:{})});if(res){setResetting(null);setNotice(`已更新 ${m.name} 的密码`);}}}>
        {!m.username&&<Input required name="username" placeholder="为原成员设置登录账号" aria-label="登录账号"/>}
        <Input required type="password" minLength={6} name="password" placeholder="输入新密码（至少 6 位）" aria-label="新密码"/>
        <Button type="submit" disabled={busy}>保存新密码</Button>
      </form>}
    </div>)}
    <form onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);setNotice("");
      const m=await run<{username:string}>("POST",path+"/members",{name:f.get("name"),username:f.get("username"),password:f.get("password"),role:f.get("role")});
      if(m){form.reset();setNotice(`已创建成员账号：${m.username}`);}}}>
      <Input required name="name" placeholder="成员名称" aria-label="成员名称"/>
      <Input required name="username" placeholder="登录账号（如 zhangsan）" aria-label="登录账号"/>
      <Input required type="password" minLength={6} name="password" placeholder="登录密码（至少 6 位）" aria-label="登录密码"/>
      <select name="role" aria-label="成员权限"><option value="reader">只读</option><option value="editor">编辑</option></select>
      <Button type="submit" disabled={busy}>创建成员账号</Button></form>
    {notice && <p role="status">{notice}</p>}</Card>;
}

export default function Teams({loaderData:{teams,selected,members}}:Route.ComponentProps) {
  const {run,busy}=useAdminAction();
  return <AdminPage title="团队权限与月度预算" actions={<Link to="/team">团队工作区</Link>}><div className="grid gap-4">
    <Card title="创建团队"><form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run("POST","/api/admin/teams",{name:f.get("name"),monthly_tokens:Number(f.get("limit"))});}}>
      <Input required name="name" placeholder="团队名称" aria-label="团队名称"/><Input required type="number" name="limit" min="0" placeholder="每月 Token 额度" aria-label="每月 Token 额度"/>
      <Button type="submit" disabled={busy}>创建团队</Button></form></Card>
    <nav aria-label="团队">{teams.map(t=><Link key={t.id} className="mr-4 underline" to={"?id="+t.id}>{t.name}</Link>)}</nav>
    {selected && <Members key={selected.id} team={selected} members={members}/>}</div></AdminPage>;
}

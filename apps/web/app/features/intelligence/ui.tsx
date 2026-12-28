import type {ButtonHTMLAttributes,InputHTMLAttributes,ReactNode} from "react";

export function Icon({name}:{name:string}) {
  return <svg aria-hidden="true" className="ti-icon" viewBox="0 0 24 24"><use href={"#i-"+name}/></svg>;
}

export function Brand() {
  return <span className="th-brand"><svg className="ti-logo" width="112" height="19" viewBox="0 0 2000 329" role="img" aria-label="Techin"><use href="#t-lockup"/></svg><b>HOT</b></span>;
}
export function Button({icon,variant="secondary",className="",children,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{icon?:string;variant?:"primary"|"secondary"|"ghost"|"text"|"accent"}) {
  return <button type="button" {...props} className={"ti-btn ti-btn--"+variant+" "+className}>{icon && <Icon name={icon}/>}{children}</button>;
}
export function Input(props:InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className="ti-input"/>;
}
export function Card({title,children}:{title:string;children:ReactNode}) {
  return <section className="ti-card ti-card--pad th-stack"><h2>{title}</h2>{children}</section>;
}
export function stamp(t?:string|null) {
  return t ? new Date(t).toLocaleString("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}) : "暂无记录";
}
export type Source={listed_week?:number;id:string;name:string;industries:string[];topics:string[];kind:string;enabled:boolean;health:string;participation_mode:string;interval_minutes:number;last_ok_at:string|null};
export function Tags({values}:{values:string[]}) {
  return <div className="th-row">{[...new Set(values)].map(v=><span className="ti-tag ti-tag--brand" key={v}>{v}</span>)}</div>;
}
export function SourceFilter({sources,onPick}:{sources:Source[];onPick:(s:Source)=>ReactNode}) {
  return <div className="th-grid">{sources.map(s=><div className="ti-card ti-card--pad th-stack" key={s.id}>
    <div className="th-row"><span className="th-emblem"><Icon name="layers"/></span><h3>{s.name}</h3></div>
    <Tags values={[...s.industries,...s.topics]}/>
    <div className="ti-muted">每 {s.interval_minutes} 分钟 · {s.health==="failing"?"采集异常":s.last_ok_at?"更新于 "+stamp(s.last_ok_at):"等待更新"}</div>
    {onPick(s)}</div>)}</div>;
}
export function filterSources(s:Source,value:string) {
  return [s.name,...s.industries,...s.topics].some(v=>v.toLowerCase().includes(value.trim().toLowerCase()));
}

export async function request<T>(token:string,path:string,method="GET",body?:unknown):Promise<T> {
  const res=await fetch("/api/team"+path,{method,cache:"no-store",credentials:"omit",
    headers:{authorization:"Bearer "+token,...(body===undefined?{}:{"content-type":"application/json"})},
    body:body===undefined?undefined:JSON.stringify(body)});
  const result=await res.json();
  if (!res.ok) throw new Error(result.detail || "团队请求失败");
  return result;
}

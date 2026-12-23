import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { IntentLink } from "../ui/IntentLink";
import { SITE } from "@aihot/site";
import {useTeam} from "../../features/intelligence/session";
import { request,Brand,Icon as Glyph } from "../../features/intelligence/ui";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { useChangelogSeen } from "../../lib/local-state";
import { rail, railIsActive, sidebar, sidebarIsActive, sections, teamItem, type Destination } from "./nav";
import { useScreen } from "./screens";
import { ThemeSwitch } from "./ThemeSwitch";
import { Filings } from "./Filings";
import { IconMore,IconBookmark } from "../icons";

/** True while the changelog has an entry newer than the one this reader last opened. */
export function useChangelogDot(latestVersion: string | null): boolean {
  const seen = useChangelogSeen();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || !latestVersion) return false;
  return !seen || seen < latestVersion;
}

function SideLink({ item, dot }: { item: Destination; dot: boolean }) {
  const { pathname, search } = useLocation();
  const active = sidebarIsActive(item, pathname, search);
  return (
    <IntentLink to={item.to} aria-current={active ? "page" : undefined} className="th-side-link">
      {"glyph" in item ? <Glyph name={item.glyph} /> : <item.icon size={18} />}
      <span className="min-w-0 truncate">{item.label}</span>
      {dot && "changelog" in item && item.changelog && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-hot" aria-label="有新的更新" />}
    </IntentLink>
  );
}

/**
 * Narrow desktops (lg up to wide: an unfolded foldable, a tablet upright, a phone on its side) leave the
 * page too little room beside the full sidebar, so the phone's tabs stand down the left side instead and
 * the rest of the sidebar sits under 我的, as on phones.
 */
function Rail({ dot }: { dot: boolean }) {
  const { pathname, search } = useLocation();
  const { tab, home } = useScreen();
  return (
    <aside className="scrollbar-thin sticky top-0 hidden h-dvh w-16 shrink-0 flex-col items-center border-r border-line bg-sidebar px-1.5 pb-[max(14px,env(safe-area-inset-bottom))] pt-5 lg:flex wide:hidden short:overflow-y-auto short:pt-3">
      <Link to="/" className="mb-3 flex size-11 shrink-0 items-center justify-center text-accent short:mb-1" aria-label={`${SITE.name} 首页`}>
        <RingMark className="size-7" />
      </Link>
      <nav className="flex w-full flex-col gap-1" aria-label="主导航">
        {rail().map((t) => {
          const on = railIsActive(t, pathname, search, tab ?? home);
          const Icon = t.icon;
          return (
            <IntentLink
              key={t.key}
              to={t.to}
              aria-current={on ? "page" : undefined}
              className={`relative flex h-14 shrink-0 flex-col items-center justify-center gap-[3px] rounded-control text-[11px] transition-colors duration-150 short:h-12 ${
                on ? "bg-accent/10 font-semibold text-ink dark:bg-accent-soft" : "font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink"
              }`}
            >
              <span className={on ? "text-accent" : ""}>
                <Icon size={20} />
              </span>
              <span className="max-w-full truncate">{t.label}</span>
              {dot && t.changelog && <span className="absolute right-2 top-2 size-1.5 rounded-full bg-hot" aria-label="有新的更新" />}
            </IntentLink>
          );
        })}
      </nav>
      <Link className="mt-auto p-3" to="/more" aria-label="更多与设置"><IconMore/></Link>
    </aside>
  );
}

export function PersonalNav({inWorkspace=false}:{inWorkspace?:boolean}){
  const {pathname,search}=useLocation();
  const current=pathname==="/team"?(new URLSearchParams(search).get("view")||"mine"):"";
  return <nav className="o-personal" aria-label="团队工作台">{sections.map(teamItem).map(item=>
    inWorkspace && item.view==="mine" && current==="mine" ? null :
    <Link key={item.view} aria-current={current===item.view?"page":undefined} to={item.to}><Glyph name={item.glyph}/>{item.label}</Link>)}</nav>;
}

export function AccountPanel(){
  const {session,logout,checking}=useTeam();
  if(checking)return null;
  if(!session)return <Link to="/team" className="o-login">登录团队账号</Link>;
  const {team,name,budget}=session.account;
  return <div className="o-account"><b>{team} · {name}</b>
    <small>本月剩余 {budget.remaining.toLocaleString()} Token</small>
    <button type="button" onClick={logout}>退出团队</button></div>;
}

function MyPacks({token}:{token:string}){
  const {key,search}=useLocation();
  const [packs,set]=useState<{id:string;name:string}[]>([]);
  useEffect(()=>{
    let live=true;
    request<{items:typeof packs}>(token,"/packs").then(p=>{if(live)set(p.items??[]);}).catch(()=>{if(live)set([]);});
    return ()=>{live=false;};
  },[token,key]);
  return <section className="th-nav-section"><h2>我的专题</h2>
    {packs.slice(0,8).map(p=><Link key={p.id} className="th-side-link" aria-current={new URLSearchParams(search).get("pack")===p.id?"page":undefined} to={"/team?view=mine&pack="+p.id}><Glyph name="layers"/><span className="truncate">{p.name}</span></Link>)}
    <Link className="th-side-link" to="/team?view=sources"><Glyph name="plus"/>配置信源包</Link>
  </section>;
}
export function Sidebar({ changelogVersion }: { changelogVersion: string | null }) {
  const {session}=useTeam();
  const dot = useChangelogDot(changelogVersion);
  // The links scroll between the wordmark and the footer; in a short window the footer would leave them
  // only a few rows, so the whole column scrolls instead.
  return (
    <>
      <Rail dot={dot} />
      <aside className="scrollbar-thin sticky top-0 hidden h-dvh th-sidebar w-[208px] shrink-0 flex-col border-r border-line bg-sidebar px-3 pb-[max(14px,env(safe-area-inset-bottom))] pt-6 wide:flex short:overflow-y-auto">
        <Link to="/" className="mb-2 flex h-[46px] shrink-0 items-center px-1 text-ink" aria-label={`${SITE.name} 首页`}>
          <Brand />
        </Link>
        <nav className="scrollbar-thin -mx-1 flex-1 overflow-y-auto px-1 short:flex-none short:overflow-visible" aria-label="主导航">
          {sidebar().map((section,index) => (
            <section className="th-nav-section" key={section.title}>
              {index>0&&<h2>{section.title}</h2>}
              {section.items.map(item=><SideLink key={item.to} item={item} dot={dot}/>)}
            </section>
          ))}
        </nav>
        {session&&<div className="overflow-y-auto max-h-[32vh]"><MyPacks key={session.token} token={session.token}/></div>}
        <div className="th-sidebar-footer">
          <SideLink item={{to:"/starred",label:"我的收藏",icon:IconBookmark}} dot={false}/>
          <SideLink item={{to:"/more",label:"更多与设置",icon:IconMore,changelog:true}} dot={dot}/>
          <AccountPanel/>
          <ThemeSwitch className="mx-1 touch:h-11" />
          {/* Centred under the buttons; the full width keeps the longer public-security number on one line. */}
          <div className="-mx-1 flex flex-col items-center gap-1.5">
            <Filings className="whitespace-nowrap text-[9.5px] leading-[1.3] text-ink-4 hover:text-ink-3" badgeSize={10} />
          </div>
        </div>
      </aside>
    </>
  );
}

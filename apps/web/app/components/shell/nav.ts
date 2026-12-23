// Site navigation in one place: the desktop sidebar's sections and the phone tab bar's tabs, the engine's
// and the site's modules'.
import type { ReactNode } from "react";
import { NAV } from "@aihot/site";
import { webModules } from "../../site-modules";
import {
  IconBolt, IconDoc, IconGrid, IconRss, IconMessage,
} from "../icons";

export interface NavItem {
  to: string;
  label: string;
  icon: (p: { size?: number }) => ReactNode;
  /** Match the path exactly (the home page). */
  end?: boolean;
  /** Shows the unread dot while the changelog has news. */
  changelog?: boolean;
}

export const sections = [
  ["mine", "我的关注", "home"], ["sources", "信源挖掘", "layers"], ["ledger", "产业台账", "trend"],
  ["wiki", "情报 Wiki", "network"], ["reports", "研究报告", "file-text"],
] as const;

type TeamItem = { view: typeof sections[number][0]; label: string; glyph: string; to: string };
export function teamItem([view, label, glyph]: typeof sections[number]): TeamItem {
  return { view, label, glyph, to: "/team?view=" + view };
}
export type Destination = NavItem | TeamItem;
type Group = { title: string; items: Destination[] };

const SECTIONS: Group[] = [{title:"工作台",items:[
  { to:"/",label:"情报纵览",icon:IconBolt,end:true },
  teamItem(sections[1]),
  { to:"/team?view=monitor",label:"监测管理",icon:IconGrid },
  { to:"/daily",label:"产业日报",icon:IconDoc },
  { to:"/team?view=ask",label:"知识问答",icon:IconMessage },
]}];

/** Whether an engine page is a way in from the navigation (site.ts NAV.hidden); a hidden page still opens. */
export const inNav = (to: string) => !(NAV.hidden as readonly string[]).includes(to);

const UP = {
  "/hot": { name: "热点榜", back: "热点", tab: "hot" },
  "/topics": { name: "主题", back: "全部主题", tab: "me" },
} as const;

/**
 * Where pages under a navigation entry lead back up to: the entry, or 精选 in its place while the site hides
 * it. `name` is for breadcrumbs and desktop back links (热点榜), `back` for the phone bar (热点), `tab` the
 * phone tab it sits under, `crumbs` its breadcrumb after the site's home.
 */
export function navUp(entry: keyof typeof UP): { to: string; name: string; back: string; tab: TabKey; crumbs: Array<{ name: string; path: string }> } {
  if (!inNav(entry)) return { to: "/", name: "精选", back: "精选", tab: "featured", crumbs: [] };
  return { to: entry, ...UP[entry], crumbs: [{ name: UP[entry].name, path: entry }] };
}

export function sidebar(): Group[] {
  const groups = SECTIONS.map(s => ({ ...s, items: s.items.filter(i => inNav(i.to)) }));
  for (const { sidebar } of webModules()) {
    if (!sidebar) continue;
    const title = sidebar.section === "内容" ? SECTIONS[0]!.title : sidebar.section;
    const group = groups.find(s => s.title === title);
    if (group) group.items.push(...sidebar.items);
    else groups.push({ title, items: [...sidebar.items] });
  }
  return groups.filter(s => s.items.length);
}

export function sidebarIsActive(item: Destination, pathname: string, search: string): boolean {
  const view = pathname === "/team" ? new URLSearchParams(search).get("view") || "mine" : null;
  if (item.to === "/team?view=sources") return view==="sources" || /^\/topics?(\/|$)/.test(pathname);
  if (item.to === "/team?view=ask") return !!view && ["ledger","wiki","reports","ask"].includes(view);
  if (item.to === "/team?view=monitor") return view==="monitor";
  if (item.to === "/") return pathname === "/" || pathname === "/all" || pathname==="/hot" || pathname.startsWith("/story/") || view === "mine";
  if (item.to === "/more") return ["/more", "/agent", "/about", "/feedback", "/changelog", "/terms", "/privacy"].includes(pathname);
  if ("end" in item&&item.end) return pathname === item.to;
  if (item.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export type TabKey =
  | "featured"
  | "hot"
  | "daily"
  | "me"
  // A module's tab.
  | (string & {});

export interface Tab {
  key: TabKey;
  to: string;
  label: string;
  icon: (p: { size?: number }) => ReactNode;
  changelog?: boolean;
}

const ENGINE_TABS: Tab[] = [
  { key: "featured", to: "/", label: "总览", icon: IconBolt },
  { key:"sources", to:"/team?view=sources", label:"信源", icon:IconRss },
  { key:"monitor", to:"/team?view=monitor", label:"监测", icon:IconGrid },
  { key:"daily", to:"/daily", label:"日报", icon:IconDoc },
  { key:"ask", to:"/team?view=ask", label:"问答", icon:IconMessage },
];

export function tabs(): Tab[] {
  return [...ENGINE_TABS.filter(t=>inNav(t.to)),...webModules().flatMap(m=>m.tabs??[])];
}
export const rail=tabs;
export function railIsActive(tab:Tab,pathname:string,search:string,_screenTab?:TabKey){
  return sidebarIsActive(tab,pathname,search);
}

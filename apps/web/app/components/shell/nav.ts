// Site navigation in one place: the desktop sidebar's sections and the phone tab bar's tabs, the engine's
// and the site's modules'.
import type { ReactNode } from "react";
import { NAV, withSubject } from "@aihot/site";
import { webModules } from "../../site-modules";
import {
  IconBolt, IconBookmark, IconDoc, IconFlame, IconGrid, IconRss, IconUser,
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
  ["mine", "我的关注", "home"], ["sources", "信源与监测", "layers"], ["ledger", "产业台账", "trend"],
  ["wiki", "情报 Wiki", "network"], ["reports", "研究报告", "file-text"],
] as const;

type TeamItem = { view: typeof sections[number][0]; label: string; glyph: string; to: string };
export function teamItem([view, label, glyph]: typeof sections[number]): TeamItem {
  return { view, label, glyph, to: "/team?view=" + view };
}
export type Destination = NavItem | TeamItem;
type Group = { title: string; items: Destination[] };

// The three feeds share the same overview. Switching the scope preserves feed filters.
const SECTIONS: Group[] = [
  { title: "浏览情报", items: [
    { to: "/", label: "情报总览", icon: IconBolt, end: true },
    { to: "/hot", label: "热点榜", icon: IconFlame },
    { to: "/daily", label: withSubject("日报"), icon: IconDoc },
  ] },
  { title: "持续跟踪", items: [
    { to: "/topics", label: "主题索引", icon: IconGrid },
    teamItem(sections[1]),
    { to: "/starred", label: "我的收藏", icon: IconBookmark },
  ] },
  { title: "分析研判", items: sections.slice(2).map(teamItem) },
];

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
  if ("view" in item) return view === item.view;
  if (item.to === "/") return pathname === "/" || pathname === "/all" || view === "mine";
  if (item.to === "/more") return ["/more", "/agent", "/about", "/feedback", "/changelog", "/terms", "/privacy"].includes(pathname);
  if (item.end) return pathname === item.to;
  if (item.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/**
 * The phone tab bar: 全部 lives beside 精选 as a switch, 热点 and 日报 are tabs, and "我的" at /more holds
 * 收藏, 外观, the tools and the site's own pages. Which tab a page sits under is declared by the page
 * itself (components/shell/screens.ts).
 */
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
  { key: "hot", to: "/hot", label: "热点", icon: IconFlame },
  { key: "daily", to: "/daily", label: "日报", icon: IconDoc },
  { key: "me", to: "/more", label: "我的", icon: IconUser, changelog: true },
];

/** The tab bar: the engine's, the modules' before 我的. */
export function tabs(): Tab[] {
  return [...ENGINE_TABS.slice(0, -1).filter((t) => inNav(t.to)), ...webModules().flatMap((m) => m.tabs ?? []), ENGINE_TABS.at(-1)!];
}

/** Compact desktops have room for a direct link to source configuration. */
export function rail(): Tab[] {
  const all = tabs();
  return [...all.slice(0, 1), { key: "sources", to: teamItem(sections[1]).to, label: "信源", icon: IconRss }, ...all.slice(1)];
}

export function railIsActive(tab: Tab, pathname: string, search: string, screenTab: TabKey | undefined): boolean {
  if (pathname === "/team") {
    const view = new URLSearchParams(search).get("view") || "mine";
    return tab.key === (view === "mine" ? "featured" : view === "sources" ? "sources" : "me");
  }
  if (tab.key === "me") return pathname === tab.to || screenTab === "me";
  return sidebarIsActive(tab, pathname, search);
}

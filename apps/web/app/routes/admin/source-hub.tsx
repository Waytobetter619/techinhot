import { useEffect,useState } from "react";
import { useAdminAction } from "../../features/admin/action";
import { TraceTimeline,type Chain } from "../../features/intelligence/TraceTimeline";
import { Form, Link, useRevalidator, isRouteErrorResponse, useLocation, useSearchParams } from "react-router";
import { SITE } from "@aihot/site";
import type { Route } from "./+types/source-hub";
import { num } from "../../features/admin/format";
import { AdminPage, Badge, Button, ButtonLink, Card, DataTable, Input, Pager, Time } from "../../features/admin/ui";
import { adminGet } from "../../lib/admin.server";

interface Page<T> {
  pool?:{calls?:number;cny?:string;unpriced?:number;id:string;name:string;health:string;last_ok_at:string|null;fail_count:number;primary_ok:string|null;industries:string[];topics:string[];packs:number;latest:string|null;registry:number|null}[];
  run?:{finished_at:string;status:string;coverage?:string;checked?:string;unavailable?:string;projects?:string;patents?:string};
  checks?:{repo:string;checked_at:string;status:string}[];
  rows: T[]; page: number; hasMore: boolean }
interface Source {
  id: number; name: string; channel_type: string; industry_tag: string; tier: string; status: string;
  last_checked_at: string | null; last_article_at: string | null; error_msg: string | null;
}
interface Metrics extends Pick<Source, "id" | "name"> {
  fetched_7d: number; pushed_7d: number; selected_7d: number; total_tokens_7d: number | null;
  total_cost_cny_7d: number | null; cost_per_selected_cny: number | null; unpriced_calls_7d: number;
}
interface Sync {
  id: number; source_id: number; status: string; run_at: string; fetched_count: number;
  pushed_count: number; filtered_count: number; duration_ms: number; error_detail: string | null;
}
interface Cost {
  id: number | string; source_id: number; created_at: string; article_id: string | null;
  stage: string; model_name: string; prompt_tokens: number | null; completion_tokens: number | null;
  cost_cny: number | null; native_amount: number | null; currency: string | null; cost_basis: string; included_in_metrics: boolean;
}
interface CrossChannelAlert {
  channels?: { channel:string; recent:number; prior:number; latest:{title:string; reference:string; url?:string} }[];
  alert_key: string; publication: string | null; patent_title: string | null; patent_date: string | null;
  project_term: string | null; patents_7d: number | null; patents_prior_28d: number | null;
  paper_id: string | null; repo: string; paper_title: string | null; paper_at: string | null; commit_sha: string | null; commit_at: string | null;
  papers_7d: number; papers_prior_28d: number; commits_7d: number | null; commits_prior_28d: number | null; detected_at: string;
}
interface Reference {
  id:string; title:string; url:string; published_at:string|null; section:string; rank:number|null;
  observedAt:string|null; codeStatus:string|null; papers:string[]; repositories:string[];
}
const sections:Record<string,string>={news:"Latent Space · AI News",podcast:"Latent Space · 播客",article:"Latent Space · 文章",alphaxiv:"alphaXiv · 热门论文"};
type Trace={id:string;title:string;source:string;url:string;at:string;digest:string;papers:string[];repositories:string[];chains:Chain[]};
const views = { traces:"跨渠道研判", references:"采集证据", sessions:"渠道授权", economy:"信源贡献", outcomes:"预警回测", canaries: "字段巡检", "paper-github": "跨渠道弱信号预警", metrics: "外部接入指标", sources: "在采信源", "sync-logs": "同步记录", costs: "成本明细" } as const;
type View = keyof typeof views;
const statusLabels: Record<string, string> = {
  active: "启用", paused: "暂停", error: "异常", success: "成功", partial: "部分成功", failed: "失败",
};
const channelLabels: Record<string, string> = {
  rss: "RSS", rsshub: "RSSHub", wechat: "微信", webpage_watch: "网页监测", trend_radar: "趋势监测",
};
const basisLabels: Record<string, string> = { actual: "实报", estimated: "估算", recorded: "账本记录", unknown: "待计价" };
const amount = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6, minimumFractionDigits: 2 });

export async function loader({ request }: Route.LoaderArgs) {
  const search = new URL(request.url).searchParams;
  const query = new URLSearchParams({ pageSize: "25" });
  for (const key of ["sourceId", "page"]) {
    const value = search.get(key);
    if (value) query.set(key, value);
  }
  const read = <T,>(list: View) => adminGet<Page<T>>(request, `/api/admin/source-hub/${list}?${query}`);
  switch (search.get("view")) {
    case "traces": return {view:"traces" as const,methods:await adminGet<Methods>(request,"/api/admin/source-hub/methods"),...await read<Trace>("traces")};
    case "references": {
      const channel = search.get("channel");
      if (channel) query.set("channel", channel);
      return {view:"references" as const,...await read<Reference>("references")};
    }
    case "sessions": return {view:"sessions" as const,...await read<{platform:string;account:string;expires_at:string;observed_at:string;active:boolean}>("sessions")};
    case "economy": return {view:"economy" as const,...await read<{id:number;name:string;days:number;first_count:number;selected:number;mean_lead_hours:number|null;reduce:boolean;unpriced_days:number}>("economy")};
    case "outcomes": return { view:"outcomes" as const,...await read<{repo:string;alert_key:string;horizon_days:number;detected_at:string;status:string;next_event:{title:string;url:string}|null;lead_hours:number|null}>("outcomes") };
    case "canaries": return { view: "canaries" as const, ...await read<{source_id:string; checked_at:string; status:string; sample_count:number; coverage:Record<string,number>}>("canaries") };
    case "paper-github": return { view: "paper-github" as const, ...await adminGet<Page<CrossChannelAlert>>(request, `/api/admin/source-hub/cross-channel?${query}`) };
    case "sources": return { view: "sources" as const, ...await read<Source>("sources") };
    case "sync-logs": return { view: "sync-logs" as const, ...await read<Sync>("sync-logs") };
    case "costs": return { view: "costs" as const, ...await read<Cost>("costs") };
    default: return { view: "metrics" as const, ...await read<Metrics>("metrics") };
  }
}

export const meta: Route.MetaFunction = () => [{ title: `信源中心 · ${SITE.name} 后台` }];

function viewLink(view: View, sourceId?: string | number | null) {
  const query = new URLSearchParams({ view });
  if (sourceId && view !== "paper-github" && view !== "references") query.set("sourceId", String(sourceId));
  return `/admin/source-hub?${query}`;
}

function SourceLink({ id, children, view }: { id: number; children?: string; view: View }) {
  return <Link to={viewLink(view, id)} className="font-medium text-accent hover:underline">{children ?? `#${id}`}</Link>;
}

function Status({ value }: { value: string }) {
  const tone = value === "error" || value === "failed" ? "bad" : value === "partial" ? "warn" : value === "paused" ? "muted" : "ok";
  return <Badge tone={tone}>{statusLabels[value] ?? value}</Badge>;
}

function Results(data: Route.ComponentProps["loaderData"]) {
  switch (data.view) {
    case "traces": return <div className="divide-y divide-line">
      <MethodPanel {...data.methods}/>
      {data.rows.map(row=><TraceCard key={row.digest} row={row}/>)}
      {!data.rows.length&&<p className="p-5">尚无明确引用论文的资讯。</p>}
    </div>;
    case "references": return <DataTable rows={data.rows} rowKey={r=>r.id} empty="暂无采集证据，请检查对应信源的采集状态" columns={[
      {key:"source",label:"来源 / 栏目",render:r=><div>{sections[r.section] ?? "未识别"}{r.rank && <div>采集时第 {r.rank} 位 · <Time at={r.observedAt}/></div>}</div>},
      {key:"title",label:"原文 / 发表时间",render:r=><div className="max-w-sm whitespace-normal"><a className="text-accent" href={r.url} target="_blank" rel="noreferrer">{r.title}</a><div><Time at={r.published_at}/></div></div>},
      {key:"paper",label:"论文",render:r=><div>{r.papers.map(id=><div key={id}><a className="text-accent" href={"https://www.alphaxiv.org/abs/"+id} target="_blank" rel="noreferrer">{id}</a> · <a href={"https://arxiv.org/abs/"+id} target="_blank" rel="noreferrer">原文</a></div>)}{!r.papers.length && "—"}</div>},
      {key:"repos",label:"仓库线索 · 待核验",render:r=>r.repositories.length?<details><summary className="cursor-pointer">{r.repositories.length} 个仓库</summary>{r.repositories.map(repo=><a key={repo} className="block text-accent" href={"https://github.com/"+repo} target="_blank" rel="noreferrer">{repo}</a>)}</details>:r.codeStatus==="unavailable"?"查询未完成":r.codeStatus==="unchecked"?"未查询":"—"},
    ]}/>;
    case "sessions": return <DataTable rows={data.rows} rowKey={r=>r.platform+r.account} empty="暂无授权会话记录" columns={[
      {key:"platform",label:"平台",render:r=>r.platform},{key:"account",label:"账号标签",render:r=>r.account},{key:"until",label:"到期时间",render:r=><Time at={r.expires_at}/>},
      {key:"state",label:"状态",render:r=>r.active?"有效":"已到期"}
    ]}/>;
    case "economy": return <DataTable rows={data.rows} rowKey={r=>r.id} empty="暂无已结算的信源贡献记录" columns={[
      {key:"name",label:"信源",render:r=>r.name},{key:"days",label:"有记录天数",render:r=>r.days},{key:"first",label:"可核对的首发",render:r=>r.first_count},
      {key:"lead",label:"平均领先（小时）",render:r=>r.mean_lead_hours?.toFixed(1) ?? "—"},{key:"selected",label:"入选篇数",render:r=>r.selected},
      {key:"status",label:"预算状态",render:r=>r.reduce?"连续 14 天超预算且无入选":r.unpriced_days?"有未计价日期":"正常"}
    ]}/>;
    case "outcomes": return <DataTable rows={data.rows} rowKey={r=>r.repo+r.alert_key+r.horizon_days} empty="暂无达到回测期限的预警" columns={[
      {key:"project",label:"项目",render:r=>r.repo},{key:"at",label:"预警时间",render:r=><Time at={r.detected_at}/>},
      {key:"window",label:"观测窗口",render:r=>r.horizon_days+" 天"},{key:"status",label:"结果",render:r=>({matched:"有后续公告",no_match:"未匹配",incomplete:"数据不完整"})[r.status]},
      {key:"lead",label:"领先时间（日粒度）",render:r=>r.lead_hours==null?"—":r.lead_hours/24+" 天"},{key:"outcome",label:"后续事实",render:r=>r.next_event?<a href={r.next_event.url}>{r.next_event.title}</a>:"—"}
    ]}/>;
    case "canaries": return <DataTable rows={data.rows} rowKey={r=>r.source_id + r.checked_at} empty="暂无字段巡检记录" columns={[
      {key:"source",label:"信源",render:r=>r.source_id},{key:"time",label:"检查时间",render:r=><Time at={r.checked_at}/>},
      {key:"status",label:"结果",render:r=>({passed:"通过",degraded:"字段缺失",unavailable:"采集失败"})[r.status]},
      {key:"coverage",label:"样本和字段覆盖率",render:r=>r.sample_count + " 条 · " + Object.entries(r.coverage).map(([k,v])=> k + " " + Math.round(v*100) + "%").join(" · ")}
    ]}/>;
    case "metrics": return <DataTable rows={data.rows} rowKey={r => r.id} empty="暂无七日指标" columns={[
      { key: "source", label: "信源", render: r => <SourceLink view="sources" id={r.id}>{r.name}</SourceLink> },
      { key: "fetched", label: "采集", align: "right", render: r => num(r.fetched_7d) },
      { key: "pushed", label: "推送", align: "right", render: r => <SourceLink view="sync-logs" id={r.id}>{num(r.pushed_7d)}</SourceLink> },
      { key: "selected", label: "入选", align: "right", render: r => num(r.selected_7d) },
      { key: "tokens", label: "Token", align: "right", render: r => num(r.total_tokens_7d) },
      { key: "cost", label: "成本（元）", align: "right", render: r => <SourceLink view="costs" id={r.id}>{r.total_cost_cny_7d === null ? `${num(r.unpriced_calls_7d)} 笔未完整计价` : amount.format(r.total_cost_cny_7d)}</SourceLink> },
      { key: "per", label: "每篇入选（元）", align: "right", render: r => r.cost_per_selected_cny === null ? "—" : amount.format(r.cost_per_selected_cny) },
    ]} />;
    case "paper-github": return <DataTable rows={data.rows} rowKey={r => r.repo + "/" + r.alert_key} empty="暂无至少两个渠道同时超过基线的预警" columns={[
      { key: "at", label: "预警时间", render: r => <Time at={r.detected_at} /> },
      { key: "project", label: "关联项目", render: r => <span>{r.repo}</span> },
      { key: "evidence", label: "触发证据", render: r => <div className="space-y-2">
        {r.channels?.map(c => <div key={c.channel}>{c.channel} · {c.latest.url ? <a className="text-accent" href={c.latest.url}>{c.latest.title}</a> : c.latest.title} · {c.latest.reference}</div>)}
        {r.publication && <div><a className="text-accent" href={`https://patents.google.com/patent/${r.publication}`}>专利 · {r.patent_title}</a><div>{r.publication} · {r.patent_date} · 匹配词 {r.project_term}</div></div>}
        {r.paper_id && <div><a className="text-accent" href={`https://arxiv.org/abs/${r.paper_id}`}>{r.paper_title}</a><div><Time at={r.paper_at} /></div></div>}
        <Link className="text-accent" to={"/admin/research?" + new URLSearchParams({topic:r.project_term || r.repo.split("/").pop()!,repo:r.repo,origin:r.alert_key})}>研判此预警</Link>
        {r.commit_sha && <div><a className="text-accent" href={`https://github.com/${r.repo}/commit/${r.commit_sha}`}>{r.repo} · {r.commit_sha.slice(0,7)}</a><div><Time at={r.commit_at} /></div></div>}
      </div> },
      { key: "counts", label: "近七日 / 前四周周均", render: r => <div>
        {r.publication && <div>专利 {r.patents_7d} / {Number(r.patents_prior_28d) / 4}</div>}
        {r.channels?.map(c => <div key={c.channel}>{c.channel} {c.recent} / {c.prior / 4}</div>)}
        {!r.channels && <><div>论文 {r.papers_7d} / {r.papers_prior_28d / 4}</div>
        <div>提交 {r.commits_prior_28d === null ? "数据不完整" : `${r.commits_7d} / ${r.commits_prior_28d / 4}`}</div></>}
      </div> },
    ]} />;
    case "sources": return <DataTable rows={data.rows} rowKey={r => r.id} empty="暂无匹配的信源" columns={[
      { key: "source", label: "信源", render: r => <div><SourceLink view="metrics" id={r.id}>{r.name}</SourceLink><div className="text-xs text-ink-4">#{r.id}</div></div> },
      { key: "channel", label: "渠道", render: r => channelLabels[r.channel_type] ?? r.channel_type },
      { key: "industry", label: "板块 / 分级", render: r => `${r.industry_tag} · ${r.tier}` },
      { key: "status", label: "状态", render: r => <div><Status value={r.status} />{r.error_msg && <p className="mt-1 text-hot">{r.error_msg}</p>}</div> },
      { key: "check", label: "最近检查", render: r => <Time at={r.last_checked_at} /> },
      { key: "article", label: "最近文章", render: r => <Time at={r.last_article_at} /> },
      { key: "logs", label: "同步记录", render: r => <SourceLink view="sync-logs" id={r.id}>查看记录</SourceLink> },
    ]} />;
    case "sync-logs": return <DataTable rows={data.rows} rowKey={r => r.id} empty="暂无同步记录" columns={[
      { key: "at", label: "同步时间", render: r => <Time at={r.run_at} /> },
      { key: "source", label: "信源 ID", render: r => <SourceLink view="sources" id={r.source_id} /> },
      { key: "status", label: "结果", render: r => <div><Status value={r.status} />{r.error_detail && <p className="mt-1 text-hot">{r.error_detail}</p>}</div> },
      { key: "fetched", label: "采集", align: "right", render: r => num(r.fetched_count) },
      { key: "filtered", label: "过滤", align: "right", render: r => num(r.filtered_count) },
      { key: "pushed", label: "推送", align: "right", render: r => num(r.pushed_count) },
      { key: "duration", label: "耗时（ms）", align: "right", render: r => num(r.duration_ms) },
    ]} />;
    case "costs": return <DataTable rows={data.rows} rowKey={r => r.id} empty="暂无成本记录" columns={[
      { key: "at", label: "记账时间", render: r => <Time at={r.created_at} /> },
      { key: "source", label: "信源 ID", render: r => <SourceLink view="sources" id={r.source_id} /> },
      { key: "article", label: "文章", render: r => r.article_id ?? "—" },
      { key: "model", label: "模型 / 阶段", render: r => <div>{r.model_name}<div className="text-xs text-ink-3">{r.stage}</div></div> },
      { key: "in", label: "输入 Token", align: "right", render: r => num(r.prompt_tokens) },
      { key: "out", label: "输出 Token", align: "right", render: r => num(r.completion_tokens) },
      { key: "cost", label: "费用", align: "right", render: r => <div>{r.cost_cny != null ? `¥${amount.format(r.cost_cny)}` : r.native_amount != null && r.currency ? `${r.currency} ${amount.format(r.native_amount)}` : "未提供"}<div className="text-xs text-ink-3">{basisLabels[r.cost_basis] ?? r.cost_basis}{r.included_in_metrics === false && " · 单独列示"}</div></div> },
    ]} />;
  }
}

export default function SourceHub({ loaderData }: Route.ComponentProps) {
  const [sp] = useSearchParams();
  const sourceId = sp.get("sourceId");
  return <AdminPage title="信源中心" actions={<ButtonLink to="/admin/sources/new">探测 / 新建信源</ButtonLink>}>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <nav aria-label="信源中心视图" className="flex flex-wrap gap-2">
        <ButtonLink to="/admin/pool">信源池与标签</ButtonLink>
        <ButtonLink to="/admin/research">脉络研判与报告</ButtonLink>
        {(Object.keys(views) as View[]).map(view => <Link key={view} to={viewLink(view, sourceId)}
          aria-current={loaderData.view === view ? "page" : undefined}
          className={`rounded-full px-3 py-1.5 text-[13px] ${loaderData.view === view ? "bg-ink text-bg" : "bg-surface text-ink-2 ring-1 ring-line hover:bg-bg-sunk"}`}>{views[view]}</Link>)}
      </nav>
      {loaderData.view === "references" && <div className="flex gap-3">
        <Link to="?view=references">全部</Link><Link to="?view=references&channel=latent">Latent Space</Link>
        <Link to="?view=references&channel=alphaxiv">alphaXiv</Link>
      </div>}
      {loaderData.view !== "traces" && loaderData.view !== "references" && loaderData.view !== "paper-github" && loaderData.view !== "canaries" && loaderData.view !== "outcomes" && loaderData.view !== "economy" && loaderData.view !== "sessions" && <Form method="get" className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="view" value={loaderData.view} />
        <Input key={sourceId ?? ""} className="!w-36" name="sourceId" aria-label="信源 ID" placeholder="信源 ID" type="number" min="1" step="1" defaultValue={sourceId ?? ""} />
        <Button type="submit">筛选</Button>
        {sourceId && <ButtonLink to={viewLink(loaderData.view)}>全部信源</ButtonLink>}
      </Form>}
    </div>
    {loaderData.view === "references" && <p className="mb-4 text-sm text-ink-2">同一篇文章中的论文和仓库分别列出，未确认对应关系。推荐仓库不自动启用，转载与热榜不重复计入跨渠道预警。</p>}
    {loaderData.view==="sources"&&<Card title={"在采信源 · "+(loaderData.pool?.length??0)}>
      {loaderData.pool?.map(s=><details key={s.id} className="py-2">
        <summary>{s.name} · {s.fail_count?"连续失败 "+s.fail_count+" 次":s.last_ok_at?"采集成功":"待采集"} · {s.packs} 个包 {s.primary_ok==="false"?" · 原站异常，备用索引运行中":""}</summary>
        <p>{[...s.industries,...s.topics].join(" / ")||"未标注"} · {s.registry?"外部主档 #"+s.registry:"未关联外部主档"}</p>
        <p>最近成功 {s.last_ok_at?new Date(s.last_ok_at).toLocaleString():"暂无"} · 最近获得正文 {s.latest?new Date(s.latest).toLocaleString():"暂无"}</p>
        <p>{s.calls?"7 天文章模型回执 "+s.calls+" 次 · 已确认人民币费用 "+(s.cny==null?"未知":"¥"+s.cny)+" · 其他或未定价 "+s.unpriced+" 次":"暂无可归属的文章模型回执"}</p>
        <Link to={"/admin/sources/"+encodeURIComponent(s.id)} className="text-accent">采集记录与配置 →</Link>
      </details>)}
      <h3>外部接入主档</h3>
    </Card>}
    {(loaderData.view==="costs"||loaderData.view==="metrics")&&!loaderData.rows.length&&<p>当前范围未关联计量记录，无法推算实际用量。</p>}
    {loaderData.view==="paper-github"&&<Card title="最近一次扫描">
      {loaderData.run?<p>{new Date(loaderData.run.finished_at).toLocaleString()} · {loaderData.run.status!=="ok"?"执行失败":loaderData.run.coverage==="no-input"?"没有可查项目":loaderData.run.coverage==="waiting"?"等待下一轮":"近期项目 "+(loaderData.run.projects??"未知")} · 本轮检查 {loaderData.run.checked??"—"} · 不可用 {loaderData.run.unavailable??"—"} · {Number(loaderData.run.patents)?"专利项目 "+loaderData.run.patents:"专利映射未启用"}</p>:<p>尚无扫描记录</p>}
      <details><summary>最新项目检查记录</summary>{loaderData.checks?.map(c=><p key={c.repo}><a target="_blank" rel="noreferrer" href={"https://github.com/"+c.repo}>{c.repo} ↗</a> · {new Date(c.checked_at).toLocaleString()} · {c.status}</p>)}</details>
    </Card>}
    {loaderData.view === "paper-github" && <p className="mb-4 text-sm text-ink-2">同一项目至少两个渠道的近七日数量高于各自前四周周均值时触发。专利按标题中的监测词与申请号计数，论文按本站收录的仓库引用计数，GitHub 按默认分支提交计数。</p>}
    {loaderData.view==="traces"&&<p className="mb-4 text-sm text-ink-2">只展示引用了论文的资讯。同篇提及的仓库须核验后才会建立关联。已存在的论文与 GitHub 预警会自动与报道中的确切标识匹配。</p>}
    <Card pad={false}><Results {...loaderData} /></Card>
    <Pager page={loaderData.page} hasMore={loaderData.hasMore} />
  </AdminPage>;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const location = useLocation();
  const invalid = isRouteErrorResponse(error) && error.status === 400;
  return <AdminPage title="信源中心" actions={<ButtonLink to="/admin/sources/new">探测 / 新建信源</ButtonLink>}><Card>
    <p role="alert" className="mb-3 text-ink-2">{invalid ? "筛选条件无效，请重新选择信源或页码。" : "暂时无法读取信源中心数据。"}</p>
    <ButtonLink to={invalid ? "/admin/source-hub" : location.pathname + location.search}>{invalid ? "重置筛选" : "重试"}</ButtonLink>
  </Card></AdminPage>;
}

function TraceCard({row:r}:{row:Trace}){
  const [paper,setPaper]=useState(""),[repo,setRepo]=useState("");
  const {run,busy}=useAdminAction();
  const done=r.chains.some(c=>c.repo===repo&&c.paper===paper);
  return <section className="grid gap-3 p-5">
    <div className="flex flex-wrap items-center gap-3 text-sm"><Badge tone={r.chains.length?"ok":"muted"}>
      {r.chains.length?r.chains.length+" 条证据链":"待核验"}</Badge>{r.source} · <Time at={r.at}/>
      <span>{r.papers.length} 篇论文 · {r.repositories.length} 个仓库线索</span>
    </div>
    <a className="text-base font-semibold hover:underline" target="_blank" rel="noreferrer" href={r.url}>{r.title} ↗</a>
    {r.chains.map(c=><div className="grid gap-2" key={c.origin+c.repo}>
      <ProjectReview chain={c}/>
      <Link className="text-accent" to={"/admin/research?"+new URLSearchParams({topic:c.repo,repo:c.repo,origin:c.origin})}>携带三条原始证据进入研究报告 →</Link>
    </div>)}
    {!r.repositories.length?<div className="flex flex-wrap gap-3 text-sm">缺少仓库引用
      {r.papers.map(id=><a key={id} className="text-accent" href={"https://arxiv.org/abs/"+id} target="_blank" rel="noreferrer">{id} ↗</a>)}</div>:
    <details>
      <summary className="cursor-pointer text-sm text-accent">逐项核验论文和仓库</summary>
      <p className="my-3 text-sm text-ink-2">先阅读原文并选择一对标识。确认后仅查询该论文摘要页和截至报道时的 GitHub 提交，不启动持续采集。</p>
      <div className="flex flex-wrap items-center gap-3">
        <select className="max-w-full rounded-control border border-line bg-surface p-2" aria-label="要核验的论文" value={paper} onChange={e=>setPaper(e.target.value)}>
          <option value="">选择论文</option>{r.papers.map(id=><option key={id}>{id}</option>)}</select>
        {paper&&<a href={"https://arxiv.org/abs/"+paper} target="_blank" rel="noreferrer" className="text-accent">论文 ↗</a>}
        <select className="max-w-full rounded-control border border-line bg-surface p-2" aria-label="要核验的仓库" value={repo} onChange={e=>setRepo(e.target.value)}>
          <option value="">选择仓库</option>{r.repositories.map(id=><option key={id}>{id}</option>)}</select>
        {repo&&<a href={"https://github.com/"+repo} target="_blank" rel="noreferrer" className="text-accent">仓库 ↗</a>}
        <Button disabled={busy||!paper||!repo||done} onClick={()=>void run("POST","/api/admin/source-hub/traces",
          {id:r.id,digest:r.digest,paper,repo,confirmed:true})}>{done?"已有证据链":busy?"核对中…":"确认并核对公开证据"}</Button>
      </div>
    </details>}
  </section>;
}

function ProjectReview({chain:c}:{chain:Chain}){
  const {run,busy}=useAdminAction();
  const [job,set]=useState(""),[message,show]=useState("");
  const {revalidate}=useRevalidator();
  const path="/api/admin/source-hub/projects";
  const target={origin:c.origin,repo:c.repo,confirmed:true};
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,tries=0;
    async function poll(){
      try{
        const res=await fetch("/api/sources/jobs/"+job);
        if(!res.ok)throw new Error();
        const data=await res.json();
        if(!active)return;
        if(data.state==="completed"){
          set("");show(data.result?.assisted?"研判已更新":"已完成静态检查，未取得语义模型结果");void revalidate();return;
        }
        if(data.state==="failed"||++tries>180)throw new Error();
        timer=setTimeout(poll,2000);
      }catch{if(active){set("");show("未能确认研判结果，请刷新检查或稍后再试。");}}
    }
    void poll();return ()=>{active=false;clearTimeout(timer);};
  },[job,revalidate]);
  async function start(auto:boolean){
    if(!window.confirm("核对该版本的公开仓库文件清单、README 和已公开资讯，允许使用站点模型。"+(auto?"并启用每日自动复核。":"本次仅运行一次。")))return;
    const r=await run<{jobId:string}>("POST",path,{...target,auto},{revalidate:false});
    if(r){set(r.jobId);show("正在核对仓库、新闻与商业化证据…");}
  }
  return <>
    <TraceTimeline chain={c} actions={f=><div className="flex flex-wrap gap-2">
      {(["accepted","rejected"] as const).filter(d=>d!==f.decision).map(decision=>
        <Button key={decision} disabled={busy||!!job} onClick={()=>void run("POST",path+"/review",
          {...target,revision:c.project!.revision,key:f.key,decision})}>{decision==="accepted"?"已核对原文，认可该关联":"排除关联"}</Button>)}
    </div>}/>
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={busy||!!job} onClick={()=>start(!!c.project?.auto)}>{c.project?"更新研判":"语义关联与复现评估"}</Button>
      {c.project?.auto?<Button disabled={busy||!!job} onClick={()=>void run("POST",path+"/stop",{...target,auto:false})}>停止每日复核</Button>:
        <Button disabled={busy||!!job} onClick={()=>start(true)}>启用每日复核</Button>}
      <small role="status">{message}</small>
    </div>
  </>;
}

type Methods={profiles:number;rows:{id:string;version:string;paper:string;paperTitle:string;repo:string;sha:string;title:string;
  url:string;relation:string;decision:string;quote:string;reason:string;score:number;snippet:string;hints:string[];verification:null|{model:string;receipt:number;secondReceipt?:number;paperQuote:string;policy:string;at:string;snapshot:string}}[]};

function MethodPanel({profiles,rows}:Methods){
  const {run,busy}=useAdminAction();
  const {revalidate}=useRevalidator();
  const [job,start]=useState(""),[message,show]=useState(""),[query,search]=useState("");
  const [filter,select]=useState("pending"),[limit,more]=useState(8),[relation,choose]=useState("");
  const path="/api/admin/source-hub/methods";
  const list=rows.filter(r=>(!filter||r.decision===filter)&&(!relation||r.relation===relation)&&
    (r.url+" "+r.title+" "+r.repo+" "+r.paper).toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:ReturnType<typeof setTimeout>,tries=0;
    async function poll(){
      try{
        const resp=await fetch("/api/sources/jobs/"+job);
        if(!resp.ok)throw new Error();
        const {state,result}=await resp.json();
        if(!active)return;
        if(state==="completed"){
          start("");show("已扫描 "+result.scanned+" 篇，新增 "+result.found+" 条候选，本轮模型核对 "+result.reviewed+" 条。");
          void revalidate();return;
        }
        if(state==="failed"||++tries>180)throw new Error();
        timer=setTimeout(poll,2000);
      }catch{if(active){start("");show("核对未完成，请刷新核实。");}}
    }
    void poll();return ()=>{active=false;clearTimeout(timer);};
  },[job,revalidate]);
  async function scan(){
    if(!window.confirm("在已发布资讯中反查相关方法，并用站点模型核对同一论文下最多 8 条待核候选，缺少可信论文原文时跳过。继续吗？"))return;
    const data=await run<{jobId:string}>("POST",path,{query,confirmed:true},{revalidate:false});
    if(data){start(data.jobId);show("正在按技术特征比对…");}
  }
  return <details className="p-5 space-y-4">
    <summary className="cursor-pointer font-semibold">无名称关联 · {profiles} 组论文与仓库 · {rows.filter(r=>r.decision==="pending"&&["method","adjacent"].includes(r.relation)).length} 条模型建议待核验</summary>
    <p>双侧原文已核对 {rows.filter(r=>r.verification).length} / {rows.length} · 机器判断保留人工复核</p>
    <p>从已发布的新闻反查已收录的论文与项目。已排除直接引用、项目简称命中。检索分用于排序，不能证明采用。</p>
    <div className="flex flex-wrap gap-2">
      <Input aria-label="反查新闻" placeholder="标题、网址、仓库或论文编号" maxLength={100} value={query} onChange={e=>search(e.target.value)}/>
      <select value={filter} onChange={e=>select(e.target.value)} aria-label="关联核验状态">
        <option value="pending">待核验</option><option value="accepted">已认可</option><option value="rejected">已排除</option><option value="">全部</option>
      </select>
      <select value={relation} onChange={e=>choose(e.target.value)} aria-label="模型研判">
        <option value="">全部研判</option>{[["method","方法相关"],["adjacent","相邻技术"],["unrelated","无关"],["insufficient","证据不足"],["candidate","待模型核对"]].map(([key,label])=>
          <option key={key} value={key}>{label} · {rows.filter(r=>r.relation===key).length}</option>)}
      </select>
      <Button disabled={busy||!!job} onClick={scan}>反查并核对下一批</Button>
      <span role="status">{message}</span>
    </div>
    <small>当前筛选 {list.length} 条。已认可的线索会进入自动知识页，保留方法和采用之间的区别。</small>
    {list.slice(0,limit).map(r=><article key={r.id} className="space-y-2 border-t border-line py-3 break-words">
      <a className="text-accent" href={r.url} target="_blank" rel="noreferrer">{r.title} ↗</a>
      <p><a href={"https://arxiv.org/abs/"+r.paper} target="_blank" rel="noreferrer">{r.paperTitle} ↗</a> · <a href={"https://github.com/"+r.repo+(r.sha?"/tree/"+r.sha:"")} target="_blank" rel="noreferrer">{r.repo} ↗</a></p>
      <p>{r.relation==="method"?"方法相关":r.relation==="adjacent"?"相邻技术":r.relation==="unrelated"?"模型判断无关":r.relation==="insufficient"?"证据不足":"待模型核对"} · 检索分 {r.score} · {r.hints.join(" / ")}</p>
      {r.verification&&<p>报道原文 · <a className="text-accent" href={r.url.includes("#")?r.url:r.url+"#:~:text="+encodeURIComponent(r.quote.slice(0,85))} target="_blank" rel="noreferrer">定位引文 ↗</a></p>}
      <blockquote className="text-sm text-ink-2">{r.quote||r.snippet}</blockquote>
      {r.verification&&<><p>论文摘要原文</p><blockquote className="text-sm text-ink-2">{r.verification.paperQuote}</blockquote>
        <small>{r.verification.model} · 回执 {r.verification.receipt}{r.verification.secondReceipt?" / 二次核对 "+r.verification.secondReceipt:""} · {r.verification.policy} · {r.verification.at} · 摘要快照 {r.verification.snapshot.slice(0,12)}</small></>}
      {r.reason&&<p>{r.reason}</p>}
      <div className="flex flex-wrap gap-2">{["accepted","rejected"].filter(d=>d!==r.decision&&(d==="rejected"||["method","adjacent"].includes(r.relation))).map(decision=>
        <Button key={decision} disabled={busy||!!job} onClick={()=>void run("POST",path+"/review",{id:r.id,version:r.version,confirmed:true,decision})}>
          {decision==="accepted"?"已核对原文，认可技术关联":"排除此关联"}</Button>)}</div>
    </article>)}
    {limit<list.length&&<Button onClick={()=>more(limit+12)}>继续查看</Button>}
  </details>;
}

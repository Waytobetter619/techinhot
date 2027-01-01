// Legacy operation snapshot. Executable query contracts live in queries.ts.
export const operations={
  "D01": {
    "name": "RSS / Atom 通用订阅",
    "origin": "公共采集",
    "input": "feedUrl 固定，acceptLanguage，ETag / Last-Modified",
    "filter": "allow/denyCategories、URL 前后缀规则、噪声、publishedAfter 均在抓回后处理",
    "returns": "标题、原文、时间、作者、GUID、分类、摘要，可有全文和媒体",
    "history": "当前 Feed 可见条目，首次默认 30 条、360 天日期门槛，逐源可覆盖",
    "increment": "轮询，条件请求 304，身份键去重，详情重试",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/rss.ts#L150 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/collect.ts#L345 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/config-keys.ts#L10"
  },
  "D02": {
    "name": "arXiv 学科订阅",
    "origin": "公共采集",
    "input": "固定学科 feedUrl，当前 cs.AI / CL / CV / LG",
    "filter": "解析摘要中的代码链接，分类及日期过滤",
    "returns": "论文 URL、标题、作者、时间、摘要、关联链接，非 PDF 正文",
    "history": "仅 Feed，线上 4 路首批各设 12",
    "increment": "沿用 RSS，论文 ID 与仓库关联去重",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/rss.ts#L208 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/references.ts#L26 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/modules/paper-github/signals.ts#L56"
  },
  "D03": {
    "name": "GitHub Releases Atom",
    "origin": "公共采集",
    "input": "owner/repo → releases.atom",
    "filter": "校验仓库与链接，详情走 E02",
    "returns": "发布标题、标签页、日期、说明，部分有仓库提交 SHA",
    "history": "Feed 可见范围，6 个仓库首批各设 10",
    "increment": "RSS 身份去重，包内可按提交合并",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/probe-gateway.ts#L31 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/content/github-release.ts#L14 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/publication/monitor.ts#L277"
  },
  "D04": {
    "name": "网页列表与更新日志",
    "origin": "公共采集",
    "input": "url、baseUrl、acceptLanguage，按站可选渲染或 Jina",
    "filter": "HTML 选择器、Markdown、Docusaurus、Intercom、mimo_home，日期正则、时区、详情规则",
    "returns": "标题、链接、发布时间，详情可补摘要、正文、图片",
    "history": "当前页，3 个生产源默认首批 30 条。无通用翻页",
    "increment": "重扫列表、URL 判重、详情预算和失败重试",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/web-list.ts#L359 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/web-list.ts#L387 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/config-keys.ts#L42"
  },
  "D05": {
    "name": "固定 JSON 接口与页面内嵌 JSON",
    "origin": "公共采集",
    "input": "url、method、headers、bodyJson 可预置固定请求，支持 html_json_key / html_window_var",
    "filter": "itemsPath、itemsObjectValues、titlePaths、authorPaths、publishedAtPath、requireBoolean、minNumeric 等本地映射",
    "returns": "标题、URL 模板、外部 ID、摘要、作者、发布时间、可选正文及 raw",
    "history": "单次响应，无通用 next 或 offset 循环",
    "increment": "按计划重读、身份去重",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/json-list.ts#L142 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/config-keys.ts#L16"
  },
  "D06": {
    "name": "公众号账号与文章详情 · Dajiala",
    "origin": "独立调度",
    "input": "ghid 或 wxid；文章详情按 URL；nickname 用于识别",
    "filter": "首轮按 post_time 截断，按 URL 身份检查已知文章",
    "returns": "标题、URL、发布时间、账号、摘要、正文和原始元数据，详情可能缺失",
    "history": "只读最新第一页，首查限近 7 天，每轮最多处理 8 篇",
    "increment": "lastCheckedAt、lastPostTime 记录状态，重读首屏，暂时失败 3 天内最多重试 3 次",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/mp.ts#L12 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/mp.ts#L46 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/providers/dajiala.ts#L59 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/preview.ts#L17"
  },
  "D07": {
    "name": "X 指定账号 · SocialData",
    "origin": "公共采集",
    "input": "from:账号、回复策略、searchType，底层复用搜索接口",
    "filter": "分片模式按作者拆分，约束 query 形式和 Latest",
    "returns": "帖子 ID、作者、URL、正文、时间、点赞、转推、浏览等",
    "history": "无水位首轮一页；无任意历史导入向导",
    "increment": "单账号 lastTweetId，符合规则的账号共享请求、独立水位，有未读页续查",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/x.ts#L115 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/x.ts#L219 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/collect.ts#L475"
  },
  "D08": {
    "name": "授权平台列表接口",
    "origin": "授权适配",
    "input": "target、partnerPlatform，微信 / X / 知乎 / 抖音 / 小红书，使用授权会话",
    "filter": "平台域名和会话校验，JSON 适配",
    "returns": "title、url、publishedAt?、summary?",
    "history": "单批最多 100，无统一回溯协议",
    "increment": "挂到 json_list 后复用公共轮询，授权到期独立检查",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/providers/licensed-feed.ts#L8 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/providers/licensed-feed.ts#L47 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/json-list.ts#L152"
  },
  "D09": {
    "name": "个人网址 · Feed 与站点地图",
    "origin": "个人监测",
    "input": "公开 URL、已探测订阅地址",
    "filter": "include / exclude 过滤标题与摘录，公共源匹配时复用",
    "returns": "title、url、published、excerpt；预览最多 3 条",
    "history": "当前响应，未做历史翻页",
    "increment": "约 30 分钟检查，URL 身份与内容摘要判版本，同地址任务共享读取",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/monitor-tools.ts#L69 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/probe-gateway.ts#L52 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/monitors.ts#L117"
  },
  "D10": {
    "name": "个人网址 · 文章列表",
    "origin": "个人监测",
    "input": "target，可选受控 render",
    "filter": "同源文章链接、选择器、时间、段落、包含排除词",
    "returns": "标题、链接、日期、摘录 ≤1500 字符",
    "history": "当前列表，未遍历历史分页",
    "increment": "同 D09，内容变化存修订",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/monitor-tools.ts#L23 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/intake.ts#L55 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/monitors.ts#L117"
  },
  "D11": {
    "name": "个人网址 · 单页变更",
    "origin": "个人监测",
    "input": "target，web / render",
    "filter": "页面主要内容清洗，截取前 1500 字符",
    "returns": "标题、原 URL、文本摘录，published 为空",
    "history": "首次仅当前内容，之后留存已观察版本",
    "increment": "标题、摘录、日期摘要对比",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/monitor-tools.ts#L43 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/monitors.ts#L117"
  },
  "D12": {
    "name": "个人网址 · JSON 订阅",
    "origin": "个人监测",
    "input": "固定公开 JSON 地址",
    "filter": "固定条目结构，读取 summary / content_text / content_html 等",
    "returns": "标题、链接、日期、摘录",
    "history": "当前响应，无分页",
    "increment": "同 D09",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/monitor-tools.ts#L53 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/intake.ts#L55"
  },
  "D13": {
    "name": "RSSHub 路由转订阅",
    "origin": "路由适配",
    "input": "X 账号、知乎用户、36氪快讯、财联社电报 → 固定路由",
    "filter": "按域名和路径匹配，受服务配置限制",
    "returns": "Feed 条目，复用个人订阅解析",
    "history": "路由返回范围",
    "increment": "下游订阅重读，路由本身没有独立水位",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/probe-gateway.ts#L23 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/monitor-tools.ts#L87"
  },
  "D14": {
    "name": "Miniflux 未读同步",
    "origin": "独立脚本",
    "input": "status=unread、order=published_at、direction=asc、limit 默认 50",
    "filter": "按 feed 分组，白名单黑名单为本地过滤，流模式另有确认逻辑",
    "returns": "源标识、entry ID、标题、链接、时间、内容、同步元数据",
    "history": "仅现有未读队列，不保证历史全量",
    "increment": "默认 5 分钟，分批最多 50，按确认与过滤策略标记已读",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/miniflux-feeder.ts#L56 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/miniflux-feeder.ts#L110 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/ingest/miniflux.ts#L16"
  },
  "D15": {
    "name": "TrendRadar 本地热榜同步",
    "origin": "独立脚本",
    "input": "按日期 SQLite 文件，news_items.id > last_id，升序 50 条",
    "filter": "平台分组，校验链接，手机链接回退",
    "returns": "平台、标题、URL、排名、首次抓取时间、榜单日期",
    "history": "可顺序重放目录已有日库",
    "increment": "每文件独立 last_id，发送成功后推进",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/trend-feeder.ts#L8"
  },
  "D16": {
    "name": "alphaXiv 热榜与代码链接",
    "origin": "独立脚本",
    "input": "MCP get_hot_feed(limit 1–100，默认 20)，可选 get_paper_code(url)，arXiv id_list 补元数据",
    "filter": "按论文 ID、排名变动、缺失或失败的代码状态筛选",
    "returns": "热榜名次、观测时间、论文元数据、代码仓库和状态",
    "history": "当期热榜，未实现任意时间段回溯",
    "increment": "SQLite alpha_seen，重入榜和排名变化可再次处理",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/alphaxiv.py#L112 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/arxiv-feeder.py#L112"
  },
  "D17": {
    "name": "GitHub 默认分支提交活动",
    "origin": "弱信号",
    "input": "owner/repo，since、until、per_page=100、page，默认分支",
    "filter": "论文原文的仓库链接、已确认映射，按 SHA 与有效时间筛选",
    "returns": "提交 SHA、时间、窗口计数、完整性标志、告警证据链接",
    "history": "滚动 35 天，最多 2 页共 200 条",
    "increment": "每轮最多检查 4 个到期仓库，6 小时冷却，7 天对比此前 28 天",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/modules/paper-github/signals.ts#L76 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/modules/paper-github/signals.ts#L104"
  },
  "D18": {
    "name": "企业官网 Careers 招聘变化",
    "origin": "研究取证",
    "input": "经主体核实的官网 URL，自动发现招聘页面",
    "filter": "JobPosting 结构化标记、岗位链接、URL 去重",
    "returns": "职位标题、招聘页、岗位 URL、首次发现时间",
    "history": "第一次建立基线；仅列本地近 30 天新增，最多 100",
    "increment": "报告调用时比较快照，新增职位入库，非独立定时任务",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/careers.ts#L8 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/careers.ts#L47 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L55"
  },
  "D19": {
    "name": "Firecrawl 单页正文补采",
    "origin": "海外公共采集",
    "input": "已核验的公开文章 HTTPS 地址，限配置域名",
    "filter": "普通正文提取不足时调用，排除登录跳转、带参数地址和非公开来源",
    "returns": "Markdown 正文、采集回执和可用的消耗信息",
    "history": "只读指定原文，不遍历站点",
    "increment": "按需调用，同一原文同一 UTC 小时复用成功回执",
    "evidence": "https://docs.firecrawl.dev/api-reference/endpoint/scrape"
  },
  "Q01": {
    "name": "X 搜索表达式 · SocialData",
    "origin": "公共采集",
    "input": "query 原生字符串，searchType Latest / Top，cursor、since_id 由适配器处理",
    "filter": "噪声过滤、身份和时间门槛",
    "returns": "帖子、作者、时间、互动数，内部 next_cursor",
    "history": "无水位首轮一页；有水位最多 10 页新结果，另有 10 页积压预算",
    "increment": "lastTweetId + xBacklog，积压段有上限，记录 dropped",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/x.ts#L82 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/x.ts#L115 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/providers/socialdata.ts#L89"
  },
  "Q02": {
    "name": "arXiv 学术雷达 · Python / aslite",
    "origin": "独立脚本",
    "input": "search_query 来自 ARXIV_CATEGORIES，默认 cs.AI、CL、LG、AR；按 lastUpdatedDate 降序，start / max_results=100",
    "filter": "本地 cutoff、TF-IDF 或带正负标签的 SVM、种子词、Top K 默认 15。种子词不是远端 q",
    "returns": "ID、标题、摘要、作者、类别、版本、时间、PDF 链接、分数、代码与机构线索",
    "history": "滚动回看默认 48 小时，每页 100 直到不足一页或低于阈值",
    "increment": "默认每 6 小时循环，本地库与 delivered ID 去重，不保证新版本重发",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/arxiv-feeder.py#L31 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/arxiv-feeder.py#L78 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/feeders/arxiv-feeder.py#L137"
  },
  "Q03": {
    "name": "arXiv 在线检索 · 研究报告",
    "origin": "研究取证",
    "input": "all 精确短语 AND submittedDate 范围，提交日期降序，max_results=12",
    "filter": "本地复核论文链接、发布时间和窗口",
    "returns": "channel、标题、日期、arXiv ID、链接",
    "history": "报告默认近 30 天，仅取一页 12",
    "increment": "每次研究重查，满 12 标有限，无独立水位",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/public-signals.ts#L79 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/public-signals.ts#L91 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q04": {
    "name": "GitHub 项目搜索",
    "origin": "研究取证",
    "input": "q=主题短语 + pushed 起止，sort=stars，order=desc，per_page=12",
    "filter": "校验 full_name、pushed_at 等，计算热度",
    "returns": "仓库名、链接、最近推送时间、累计 Stars 引用与热度",
    "history": "报告近 30 天，一页 12",
    "increment": "按报告查询，无断点或持续新增比较",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/public-signals.ts#L67 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q05": {
    "name": "GitHub PR 统计",
    "origin": "研究取证",
    "input": "repo、is:pr、created 或 merged 时间范围，两次 search/issues，per_page=1",
    "filter": "拒绝 incomplete_results，按 30 天计算日均",
    "returns": "两类 total_count、日均、检索式、查询链接、统计时间",
    "history": "报告 30 天，只有聚合值",
    "increment": "按报告重算，无单条 PR 游标",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/public-signals.ts#L13"
  },
  "Q06": {
    "name": "Hacker News 主题检索",
    "origin": "研究取证",
    "input": "Algolia query、tags=story、created_at_i 数值时间范围、hitsPerPage=20",
    "filter": "互动热度折算",
    "returns": "标题、创建时间、讨论链接、引用标识、可选热度",
    "history": "报告 30 天，首 20 条",
    "increment": "重查，无水位",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/public-signals.ts#L28"
  },
  "Q07": {
    "name": "Polymarket 议题检索",
    "origin": "研究取证",
    "input": "q、limit_per_type=10",
    "filter": "本地 updatedAt 窗口、Yes 选项及价格校验，最多 30 条",
    "returns": "问题、更新时间、Yes 报价、累计成交量、链接、热度",
    "history": "报告仅从当前结果滤近 30 天，不是历史价格曲线",
    "increment": "按需重查",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/public-signals.ts#L39"
  },
  "Q08": {
    "name": "YouTube 搜索与授权字幕",
    "origin": "研究取证",
    "input": "q、type=video、closedCaption、publishedAfter / Before、date 降序、maxResults=5；按 videoId 查首条字幕轨并读取 VTT",
    "filter": "本地按主题抽取带秒数的字幕片段",
    "returns": "片段文本、视频名、发布时间、定位链接",
    "history": "近 30 天，首 5 个视频，首轨",
    "increment": "按研究任务重查，无水位",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/youtube.ts#L7 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/youtube.ts#L24"
  },
  "Q09": {
    "name": "MIT News AI 与 The Next Platform 辅助索引",
    "origin": "公共采集",
    "input": "仅两条批准域名。Google News RSS 用 site、固定关键词和 when:30d；HN 按 URL 域名、story、50 条",
    "filter": "域名、标题、时间和原始 URL 交叉核对，保留待匹配项",
    "returns": "原站链接、标题、日期、来源证据、primary / google / hn 状态",
    "history": "Google 取近 30 天最多 100 项，HN 当前 50 条，非全站历史",
    "increment": "与主 RSS 并行请求，按原文归并、保留 pending",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/publisher-indexes.ts#L52 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/sources/publisher-indexes.ts#L88"
  },
  "Q10": {
    "name": "元宝 SearchPro",
    "origin": "人工单次",
    "input": "Query、固定 Cnt=10、Freshness=d30",
    "filter": "URL 校验，限返回标题和摘要长度",
    "returns": "标题、链接、passage 摘录、日期",
    "history": "近 30 天最多 10 条，不翻页",
    "increment": "人工确认单次请求，授权绑定用户、团队、请求摘要和时限",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/search-review.ts#L13 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/discovery.ts#L31 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/teams/discovery.ts#L123"
  },
  "Q11": {
    "name": "Techin 产业舆情资讯 · REST",
    "origin": "独立脚本",
    "input": "release_time between，is_high_value_site = 可选，industries_value_list is_not_null / contains_any，时间和 URL 排序",
    "filter": "产业白名单、按来源网站分组，检查时间和 URL",
    "returns": "ai_title、article_title、article_translate_title、url、website_name、release_time、industries_value_list",
    "history": "默认首轮回看 48 小时，可调；50 条/页，默认每轮最多 150",
    "increment": "时间 + URL 复合水位，默认 15 分钟，积压 1 分钟，失败 5 分钟",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/techin-feeder/techin-feeder.ts#L37 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/techin-feeder/techin-feeder.ts#L123 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/scripts/techin-feeder/techin-feeder.ts#L224"
  },
  "Q12": {
    "name": "Techin 企业实体消歧 · MCP",
    "origin": "实体查询",
    "input": "企业全景画像，企业名称、统一社会信用代码、证券代码、企业简称依次 =",
    "filter": "多重匹配不直接归一",
    "returns": "企业名称、企业简称、统一社会信用代码、最新网址、证券代码",
    "history": "单个字段首页 2 条，用于判断歧义",
    "increment": "按主题解析，无增量",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L90"
  },
  "Q13": {
    "name": "Techin 企业集团图谱 · MCP",
    "origin": "实体查询",
    "input": "成员企业统一社会信用代码 = 已核实代码",
    "filter": "校验主体关系",
    "returns": "集团主体企业名称、企业集团名称、成员企业名称、成员企业统一社会信用代码、综合持股比例",
    "history": "首页 30 行，当前关系",
    "increment": "按报告查，无游标",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L62"
  },
  "Q14": {
    "name": "Techin 专利预警 · REST",
    "origin": "弱信号",
    "input": "仅人工确认 repo→term，patent_title like %term%，public_announcement_date between，按公告日及号升序",
    "filter": "项目名边界校验，按申请号归并、每申请取窗口内最早公开",
    "returns": "public_announcement_number、public_announcement_date、patent_title、application_number",
    "history": "35 天，最多 10×50，超限不报完整",
    "increment": "近 7 天对比此前 28 天，滚动复查与告警防重",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/modules/paper-github/patents.ts#L39 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/modules/paper-github/signals.ts#L100"
  },
  "Q15": {
    "name": "Techin 上市企业公告 · MCP",
    "origin": "研究时间线",
    "input": "公告标题 like 主题，公告日期 between，日期倒序",
    "filter": "非企业等值分支复核主题和日期；关联字段只在普通时间线请求",
    "returns": "公告标题、公告日期、下载源地址",
    "history": "报告回看 3 年但只取首 30 行；显式数据集子集模式至多 5×30",
    "increment": "事件或报告触发，非包级游标",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L146 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L154 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q16": {
    "name": "Techin 投融资全景分析 · MCP",
    "origin": "研究时间线",
    "input": "投资事件名称 like 主题，或已确定企业时改为 获投企业名称 = 企业全称，投资日期 between，日期倒序",
    "filter": "非企业等值分支复核主题和日期；关联字段只在普通时间线请求",
    "returns": "投资事件名称、投资日期、新闻来源链接；关系字段 获投企业名称",
    "history": "报告回看 3 年但只取首 30 行；显式数据集子集模式至多 5×30",
    "increment": "事件或报告触发，非包级游标",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L147 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L154 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q17": {
    "name": "Techin 招投标分析 · MCP",
    "origin": "研究时间线",
    "input": "招投标公告标题 like 主题，或已确定企业时改为 中标单位名称 = 企业全称，招投标公告发布日期 between，日期倒序",
    "filter": "非企业等值分支复核主题和日期；关联字段只在普通时间线请求",
    "returns": "招投标公告标题、招投标公告发布日期、项目编号；关系字段 中标单位名称",
    "history": "报告回看 3 年但只取首 30 行；显式数据集子集模式至多 5×30",
    "increment": "事件或报告触发，非包级游标；映射启用后也可查 35 天预警窗口",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L148 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L154 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q18": {
    "name": "Techin 产业政策分析 · MCP",
    "origin": "研究时间线",
    "input": "政策标题 like 主题，发布日期 between，日期倒序",
    "filter": "非企业等值分支复核主题和日期；关联字段只在普通时间线请求",
    "returns": "政策标题、发布日期、政策原文URL；关系字段 发布单位、政策关联产业链节点名称集合",
    "history": "报告回看 3 年但只取首 30 行；显式数据集子集模式至多 5×30",
    "increment": "事件或报告触发，非包级游标；映射启用后也可查 35 天预警窗口",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L149 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L154 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q19": {
    "name": "Techin 专利全景画像 · MCP",
    "origin": "研究时间线",
    "input": "专利标题 like 主题，或已确定企业时改为 第一专利权人名称 = 企业全称，专利公开公告日 between，日期倒序",
    "filter": "非企业等值分支复核主题和日期；关联字段只在普通时间线请求",
    "returns": "专利标题、专利公开公告日、专利公开公告号；关系字段 发明人名称列表、第一专利权人名称、IPC主分类号",
    "history": "报告回看 3 年但只取首 30 行；显式数据集子集模式至多 5×30",
    "increment": "事件或报告触发，非包级游标",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L150 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L154 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  },
  "Q20": {
    "name": "Techin 企业全景画像 · MCP",
    "origin": "研究时间线",
    "input": "企业名称 like 主题，或已确定企业时改为 企业名称 = 企业全称，成立日期 between，日期倒序",
    "filter": "非企业等值分支复核主题和日期；关联字段只在普通时间线请求",
    "returns": "企业名称、成立日期、统一社会信用代码",
    "history": "报告回看 3 年但只取首 30 行；显式数据集子集模式至多 5×30",
    "increment": "事件或报告触发，非包级游标",
    "evidence": "https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L151 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/techin.ts#L154 https://github.com/Waytobetter619/techinhot/blob/917f830b63c4412982a9031cea3ad17955431c4d/packages/backend/src/research/reports.ts#L28"
  }
} as const;

# TechinHOT 国内外多渠道监测与信源中控台升级包

采集服务与推送脚本独立运行。管理员可通过现有会话查询信源中心的数据。

## 从首个订阅到同步记录

1. 升级主站，按现有部署方式运行迁移并重新启动 API、worker 和 Web。主站 Docker 编排的 setup 服务会执行迁移。将主站的 `INGEST_TOKEN` 设为至少 16 位的随机值。先升级接收端，再启用新 feeder，以便 API 能接收整批被过滤的记录。
2. 在 `deploy/collectors/` 下复制 `.env.collectors.example` 为 `.env.collectors`，填写独立的数据库密码、Miniflux 管理员密码和 WeWe-RSS 授权码。数据库密码会嵌入连接 URI，可使用随机十六进制串。在这个目录运行以下命令启动 Miniflux，等待健康检查成功。

   ```sh
   docker compose --env-file .env.collectors up -d miniflux
   curl -fsS http://localhost:8080/healthcheck
   ```

3. 登录 Miniflux，先添加一个可访问的订阅并确认有未读文章。也可以导入 `industry/opml/techinhot-starter.opml` 中的 24 个订阅。清单里的 `http://rsshub:1200` 地址用于容器间访问；使用这些地址需同时启动 RSSHub。Miniflux 默认拒绝内网订阅，只有在此实例的订阅来源和用户均可信时，才在采集环境文件中设置 `MINIFLUX_ALLOW_PRIVATE_FEEDS=1` 并重建 Miniflux。该选项对整个实例生效。[Miniflux 配置说明](https://miniflux.app/docs/configuration.html)
4. 在 Miniflux 的 API 密钥设置中创建 token，填入采集环境文件的 `MINIFLUX_API_KEY`。将同一份主站推送密钥填入 `INGEST_TOKEN`。`TECHINHOT_API_URL` 应是从 feeder 容器能访问的主站地址；同机主站 Docker 默认使用 `http://host.docker.internal:3000`，调整过 Web 端口时同步修改。按需设置白名单和黑名单，关键词以逗号分隔。
5. 启动 feeder 并查看第一次同步。要启动其他采集服务，可从同一目录运行 `docker compose --env-file .env.collectors up -d`。WeWe-RSS 的公众号订阅、网页变更监控任务和 TrendRadar 配置需要各自设置；要进入此同步链路，须将可订阅的输出加入 Miniflux。

   ```sh
   docker compose --env-file .env.collectors --profile feeder up -d miniflux-feeder
   docker compose --env-file .env.collectors logs --tail=50 miniflux-feeder
   ```

6. 登录主站，进入 **后台 → 信源中心**（`/admin/source-hub`）。在“信源主档”按名称核对刚同步的订阅，再查看对应的同步记录。新外部信源默认处于隔离参与模式。要让内容参与精选，请在原有后台“信源”页审核其参与方式，并按主站部署说明配置模型凭证、启用模型处理。

原生运行 feeder 时需 Node.js 24.22.1 或更高版本。在仓库根目录执行 `node --env-file=deploy/collectors/.env.collectors scripts/feeders/miniflux-feeder.ts`。此时 `MINIFLUX_URL`、`TECHINHOT_API_URL` 均使用从宿主机可达的地址，例如本机默认端口 8080、3000。

## 如何核对七日指标

- **采集与推送**按 Miniflux 订阅 ID 和条目 ID 去重。整批过滤也会登记。成功送达后才确认已读；重复投递可以再次确认已读，同一条目只计一次采集和一次推送。无法连接主站时先查看 feeder 的容器日志。
- **入选**取近七日发布且当前仍公开入选的文章。多来源发现同一篇文章时归给最早发现的信源，历史文章缺少发现记录时使用文章归属。筛选和发布异步进行，刚推送时入选数可能为零。
- **成本**按可归给单篇文章的实际模型调用尝试列明；缓存复用不会新增调用。跨文章的日报或事件摘要不分摊。金额保留供应商报告的币种和计价依据；有调用缺少实际人民币金额时，人民币合计及单篇成本显示未完整计价。已登记的手工明细仍可查阅，托管订阅的七日成本只汇总调用记录。

## 管理员只读 API

| GET 路径 | 返回内容 | 排序 |
| --- | --- | --- |
| `/api/admin/source-hub/sources` | 信源配置、状态和最近错误 | 信源 ID 升序 |
| `/api/admin/source-hub/sync-logs` | 每次同步的数量、耗时和错误详情 | 同步时间降序 |
| `/api/admin/source-hub/costs` | 每条成本记录的文章、模型、处理阶段、token 数和人民币金额 | 记账时间降序 |
| `/api/admin/source-hub/metrics` | 每个信源近 7 日的采集、推送、入选、token 和成本汇总 | 信源 ID 升序 |

四个接口均接受可选参数 `sourceId`，使用信源主档的数字 ID，例如 `GET /api/admin/source-hub/costs?sourceId=17&pageSize=20`。`page` 从 1 开始，`pageSize` 默认为 50，最大为 100。每页返回 `rows`、`page`、`pageSize` 和 `hasMore`。无匹配记录时返回空数组；近 7 日入选数为零时，单篇入选成本为 `null`。

## 原型和正式后台

浏览器可直接打开 `apps/source-hub/prototype.html` 和 `apps/source-hub/saas-prototype.html`。前者展示信源管理和成本明细，后者演示雷达、研判、报告版本和 Markdown 下载。示例数据只用于交互演示。正式数据的入口是主站后台的信源中心和新建信源页。

## 正式探测和网页修复

管理员在「信源中心 → 探测 / 新建信源」输入网页地址或公众号名称。API 和 worker 均需运行。管理员会话及 CSRF 保护下的 `POST /api/sources/probe` 接受 `{"input":"…"}`，返回 HTTP 202 和 jobId。通过 `GET /api/sources/jobs/:id` 查询样本、待绑定状态或失败原因。RSSHub 映射需要实际预览后确认。Sitemap 提供探索样本。微信需要绑定对应公众号，商业渠道需要另配授权供应商。

网页规则在 worker 中使用站点默认模型、预算和回执通道生成。系统执行 CSS 规则，从实际页面取样。普通 HTML 直接读取；动态网页需设置 `SOURCE_RENDER_ENDPOINT` 为受控 Browserless 的 /content 地址，并将允许渲染的**精确 origin** 列入 `SOURCE_RENDER_ORIGINS`。部署时对浏览器的导航与子资源执行网络隔离，阻断内网、宿主和元数据地址。内网渲染端点还须列入主站的 `PRIVATE_FEED_HOSTS`。

故障网页在信源详情页可手动触发 `POST /api/sources/:id/heal`，ID 为主站采集器的字符串 ID。设置 `SOURCE_AUTO_HEAL_ENABLED=true` 后，worker 在连续第三次列表匹配失败时自动入队。规则通过实页复核后以条件更新写入采集配置，并记录审计日志。访问受限、登录失效和网络错误返回相应的复核状态。实际恢复要看下一次成功采集。

## 学术和热榜采集

- 在采集目录运行 `docker compose --env-file .env.collectors --profile academic up -d --build arxiv-sanity`。需支持 Git 源 ADD 的 BuildKit。使用固定版本 arxiv-sanity-lite 的论文解析器和 SQLite 数据接口。每六小时更新最近 48 小时的论文，按种子词 TF-IDF 和机构、代码线索选 Top 15。分类、窗口、种子词和 K 可以调整。空 token 仅预览，成功入库后才记录论文 ID。先运行主站种子导入，arxiv-sanity 将登记为 T1 学术弱信号，默认隔离。已存在的信源保留管理员设置。
- TrendRadar 随镜像载入同版 6.12.0 的默认配置。自定义文件放在 `deploy/collectors/config/trendradar/`，容器启动时覆盖对应的镜像内文件。启用本地 SQLite 新闻存储后运行 `docker compose --env-file .env.collectors --profile trends up -d trend-feeder`。脚本只读 `output/news/YYYY-MM-DD.db`，按平台、每批最多 50 条推送，确认后保存位置。热榜首次观察时间保存在来源元数据，新闻原文发布时间未知时留空。
- 先执行主站迁移，再升级 Techin 历史 feeder。新增观察通过 `POST /api/ingest/history` 进入 `techin_history`。已有数据和游标沿用，不主动重跑历史。跨库实体关联、向量检索和回测的验收目标见 [PRD v2](PRD_V2.md)。

## Latent Space 和 alphaXiv 采集证据

打开后台「信源中心 → 采集证据」查看原文、发表时间、栏目、论文编号和候选仓库。接口为管理员专用的 `GET /api/admin/source-hub/references`，支持 `channel=latent` 或 `channel=alphaxiv` 以及常规分页。记录按原文发表时间排列，排名是最近一次记录的热榜位置，不能用来判断当前是否还在榜。原文中的链接只提取编号或仓库名，不自动访问。公开内容仍受原有发布规则约束。

### Latent Space

沿用 `rss-latent-space`，兼容原地址 `https://www.latent.space/feed` 和 [官方总订阅](https://latent.space/feeds/all.xml)，并读取 [AI News](https://latent.space/feeds/news.xml)。两路独立处理 ETag 和修改时间，按发布时间合并，进入已有的原文 URL 去重、时间窗口和发布流程。辅助订阅故障时，总订阅继续入库，抓取明细记录 `newsUnavailable`。首次导入的默认上限为 30 篇，已有实例保留管理员设置。不会回填已离开两份订阅的历史记录。

栏目过滤值为 `latent:news`、`latent:podcast`、`latent:article`。`articles.raw.latent` 保存栏目和文中提及的论文、GitHub 仓库，每类最多 100 个。相同论文的不同版本合并为一个编号，PR 和 release 归到所在仓库。不得将同篇简报中的所有论文和所有仓库两两配对。

### alphaXiv

复用 academic 采集器、投递令牌及 SQLite 检查点，不新增服务。[官方 MCP 文档](https://www.alphaxiv.org/docs/mcp)列出授权方式和各工具的额度要求。配置仅放在 `deploy/collectors/.env.collectors`，勿把密钥传给前端。主站 `.env` 不负责启用此采集器。

| 设置 | 默认值 | 用途 |
| --- | --- | --- |
| `ALPHAXIV_ENABLED` | false | 经人工确认后才启用热门论文获取 |
| `ALPHAXIV_API_KEY` | 空 | 服务端专用密钥，未启用时不读取 |
| `ALPHAXIV_HOT_LIMIT` | 20 | 每轮读取的 Hot 首页条目数，允许 1–100 |
| `ALPHAXIV_CODE_ENABLED` | false | 可选的论文代码查询，仅作为待核验线索 |

先更新接收端，再重建 academic 采集器。未启用时，无需账号或额外配置。启用后通过固定 HTTPS 地址调用 `get_hot_feed`，只接受新版数字 arXiv 编号，忽略博客及非 arXiv 条目。用 arXiv 官方 Atom 元数据核对标题、摘要、作者和原始发表时间。榜单仅是发现渠道，不作为独立论文证据。无论从哪条入口发现，都按同一个 `arxiv-sanity` 信源、同一个 arXiv URL 入库，重复投递只更新相应热榜信息。榜单信息在 `articles.raw.alphaxiv`，只有主站确认接收才记已投递，榜单位置改变、重新入榜和代码查询失败可重新处理。

若启用 `get_paper_code`，只保留 `github_url` 对应的仓库，第三方复现不视为官方实现。候选与 `raw.arxiv.code` 分开保存，不进入自动扫描。论文摘要直接提及的仓库按已有规则处理。不调用个性化推荐、模型检索、收藏、关注和发布工具。无授权时可用 academic 采集器的 Python 依赖及上游 aslite，在仓库根目录执行 `python tests/arxiv_feeder_test.py` 做模拟验证。该测试不会向外网发请求。

## 论文与 GitHub 弱信号预警

管理员进入「信源中心 → 跨渠道弱信号预警」可查看每次首次触发的论文、提交及两条原始链接。部署后执行既有数据库迁移，启动 API、Web、worker 与 academic 采集器，并在 worker 设置 `COLLECT_ENABLED=true`。该功能不调用模型，也不需要 GitHub 令牌。

worker 每 15 分钟从已启用的 arxiv-sanity 来源查找论文摘要或采集元数据明确提及的 GitHub 仓库，按完整 owner/repo 匹配。只扫描近七日有合格论文的仓库，每轮至多四个，优先检查尚未扫描及最久未查的仓库；同一仓库间隔六小时复查。GitHub 证据取自公开 API 的默认分支提交，以 committer 日期计数。

每个仓库分别计算近七天的去重论文数、去重提交数，以及紧邻其前 28 天两项计数各自的周均值。两项均严格超过基线且均有近期证据时，保存该论文与仓库的第一条预警。列表展示触发时的数值。历史回填不会作为近期论文触发；同一篇论文同一仓库跨轮次只提醒一次。仓库同名、只有论文标题相似或只有 GitHub 活动都不足以关联。论文链接代表「文中提及」，可能指向作者项目或依赖库。零论文基线指本站样本中未收录历史引用，覆盖范围随采集配置和上线时间变化。

每次公开 API 查询最多两页、每页 100 次提交。没有取得完整时间窗、仓库不可访问、超时或被限流时跳过该仓库，不使用部分数据生成预警。运行记录可在 worker 的 `signals.paper-github` 任务结果与 `paper_github_checks` 表核对。管理员可在同一预警列表查看下述专利渠道。

历史回放样本使用 [HQ-SAM 论文第一版](https://arxiv.org/abs/2306.01567v1) 和 [SysCV/sam-hq 提交](https://github.com/SysCV/sam-hq/commit/86e1b75e2606edec64300e8787dd7efeae817bcd)。以 2023-06-08 00:00 UTC 为观察时点，近七日样本为一篇引用论文、18 次提交，前四周样本均为零。在独立数据库中生成一条预警；并发扫描和再扫描保持一条。

### 专利公开公告

worker 使用现有 `COLLECT_ENABLED=true` 开关。在同一环境提供有「专利全景画像」读取权限的 `TECHIN_TOKEN`，配置 `PATENT_PROJECTS_JSON='{"isl-org/open3d":"Open3D"}'` 后重启 worker。可在 JSON 中增加其他仓库与独特项目名的一对一映射。留空时继续原有论文和 GitHub 监测。发布时先运行仓库原有数据库迁移。

每次轮到一个配置项目时，worker 按公开公告日向 Techin 查询完整的近 35 天标题匹配记录，读取公告号、公告日、标题、申请号。查询使用包含匹配，计数前再核对完整项目词；例如 Open3DPlus 不会命中 Open3D。一个申请的多份公告在该窗口内只按最早一份计数。公开日按日期粒度统计，统一换算为 UTC 零时。这里衡量项目被专利标题提及的频次，同族在不同国家的申请可能各计一次，映射也不说明申请人与仓库存在权属关系。

专利近七日去重申请数高于前 28 日周均值，并且论文或 GitHub 至少一侧也越过各自的基线时，生成站内预警。GitHub 不可用时仍允许「专利＋论文」触发。每个项目、每个申请只在首次满足条件时记一条，并保存当时过线渠道的证据。原论文预警保留，专利预警以申请为单位并列呈现。每次查询每页 50 条，最多十页；未取完、缺失关键字段或来源不可用时，跳过专利判定并记录检查状态。项目在原有每轮四个仓库、每仓六小时复查的预算内轮转。

后台从 `/api/admin/source-hub/cross-channel` 分页读取统一列表。旧的 `/api/admin/source-hub/paper-github` 继续提供原来的双渠道记录和字段。

**真实数据回放。** 以 2026-08-05 00:00 UTC 为观察时点，Techin 对标题包含 Open3D 的 35 日查询返回一条公告：[CN122492795A](https://patents.google.com/patent/CN122492795A/zh)，公开日 2026-07-31。以完整仓库名独立读取 [Open3D 提交记录](https://github.com/isl-org/Open3D/commit/f564173db2d49aaa9c9d7244b7244df26e5a51e7)。近七日计一项专利申请、九次提交；前 28 日为零项申请、七次提交，对应周均 0 和 1.75。空论文库也生成一条预警。可复查的公告元数据和 16 个提交的哈希与时间保存在模块测试的 `open3d-patent.json`，集成测试从这些公开记录回放。计数范围仅覆盖该项目名和该仓库默认分支。

## 预警、研究报告与回测

正式后台的「信源中心 → 脉络研判与报告」连接当前热点排行、跨渠道预警和数据库中的报告版本。从预警发起的报告保留触发时的原始证据。管理员也可输入公开检索主题与可选的 GitHub 仓库。任务在 worker 执行；启用采集后，主题会提交至已配置的外部数据服务。报告区分近 30 天观测与历史材料，搜索只返回有限样本；未取得数据的渠道单独显示。报告可修订、添加修订说明并查看历史版本，可下载 Word、Markdown 或打印为 PDF。

- Techin MCP 使用服务端的 HTTPS 地址 `TECHIN_MCP_URL` 与 `TECHIN_MCP_API_KEY`。查询涉及企业全景画像、招投标分析、产业政策分析、专利全景画像、上市企业公告和投融资全景分析。网页端只读取任务结果。企业名称、简称、信用代码或证券代码唯一精确匹配后，worker 可根据登记官网寻找招聘页；首次读到的岗位作为基线。以后查询观察到的新岗位记入报告。识别范围包括标准 JobPosting 以及 Greenhouse 和 Lever 职位链接。
- GitHub 分别统计近 30 天新建与合并 PR。市场信号记录带更新时间和选项名的 Yes 报价。Hacker News 使用帖子创建时间。YouTube 字幕检索需要有字幕下载权限的 `YOUTUBE_CAPTIONS_ACCESS_TOKEN`，证据指向带时间点的视频。未获授权或只取到部分数据时显示渠道覆盖状态。
- `PATENT_PROJECTS_JSON` 指定项目与监测词。招投标及政策两路按公告日期去重比较；政策仅采用带原文链接的征求意见。数量窗口不完整时跳过该渠道的计数。与独立的第二路异动相遇才生成预警。可在「预警回测」查看 30 天、90 天后匹配到的融资或上市企业公告及按日计算的领先时间。无后续匹配只表示所查数据中未找到相关记录。
- 以 2026-11-25 为观察日，用 Techin MCP 返回的完整历史窗口回放“电力零售”。按相同项目去重后，招投标最近 7 天 11 条、之前 28 天 11 条，基线为每周 2.75 条。带原文的政策征求意见最近 7 天 1 条、之前 28 天 0 条。两路共同触发 1 条落库预警，同一观察日复跑新增 0 条。该回放只使用这两路记录。[政策原文入口](https://yyglxxbsgw.ndrc.gov.cn/sa.html#/dlscjbgz)
- `RESEARCH_ANALYSIS_ENABLED=true` 搭配现有模型开关启用多视角研判，每条假设要求有可点击来源和可核对的原文摘录。模型调用经过既有预算与回执。`RESEARCH_AUTO_ENABLED=true` 允许 worker 定时将近期弱信号及热榜前 5% 提交给研究任务，按触发事件去重。
- 「字段巡检」使用 `SOURCE_CANARIES_JSON` 指定真实信源 ID、预期字段、最小样本数与覆盖率。例如 `[{"sourceId":"my-rss","fields":["title","publishedAt","excerpt"],"minSamples":2,"minCoverage":0.9}]`。使用当前采集器配置。已启用网页规则自愈时，候选规则须通过同一巡检才可写回。
- 「信源贡献」展示可计价的 Miniflux 信源、可对比的跨源首发、首发领先时间、入选和超支记录。日级结算使用 UTC；未取得可靠成本的日期不能用于判定持续超预算。
- 已签约渠道可由授权服务向 worker 只读挂载 `SOURCE_PARTNER_SESSIONS_FILE`。内容为 JSON 数组，每项包含 `platform`、固定 HTTPS `endpoint`、每次读取的合同估价 `priceCny` 与 `sessions`。每个会话包含 `account` 标签、ISO `expiresAt`、`header`（Authorization、Cookie 或 X-Api-Key）和 `value`。适配器向固定地址发送 GET，查询参数 `target` 为订阅地址；服务须返回带 `items` 数组的 JSON，元素包含 title、url 及可选 publishedAt、summary。后台只展示标签和有效期；变更文件后下次读取即生效。到期提醒遵守现有飞书内部通知开关。
- 可选流式部署使用采集器 Compose 的 `stream` 和 `feeder` 两个 profile，并设置 `FEEDER_STREAM_URL=http://redpanda:8082/topics/techinhot.ingest`。Miniflux 将原始批次写入内部 Kafka 兼容日志，消费者交给站内已有预筛、入库和模型流水线。主站落库回执确认后 feeder 标记已读，重复投递按来源和条目 ID 去重。
- 开启历史语义召回时，使用装有 pgvector 的 PostgreSQL 17 镜像，执行项目迁移后用 psql 在自动提交模式执行 `deploy/research/pgvector.sql`。设置 `RESEARCH_VECTORS_ENABLED=true`、`EMBEDDING_DIMS=1024` 及模型开关和预算。worker 分批索引近三年的历史标题，报告将向量近邻单列为相关材料。首次建索引的耗时与费用随档案量和模型计价变化。
- arXiv 支持在采集器配置 `ARXIV_TRAINING_JSON` 传入人工标注的正反例，例如包含 `text` 和布尔 `relevant` 的对象数组。配置两类样本后启用本地 TF-IDF 与线性 SVM 排序。可选 `SOURCE_FAST_T1_ENABLED=true` 放宽高频 T1 RSS 的自动轮询下限，实际端到端时效须结合抓取与送达记录验收。
- 工商主体优先按企业全称、统一社会信用代码、证券代码或唯一简称解析。已解析主体按中标单位、专利权人或获投企业字段取数，集团持股关系保留数据集、成员信用代码及观察日期。关系变化基于两次已存观察；首次抓取只建立基线。
- `SOURCE_ECONOMY_CONTROL_ENABLED=true` 允许按日结算调整实时分析队列。持续 14 天超预算且零入选的源延后 1 小时并降低优先级；具有可核对首发和实际入选的源优先处理。硬预算由原有服务预算控制。
- 按主题推送报告时，在 worker 配置 `RESEARCH_DELIVERY_ENABLED=true`、`RESEARCH_DELIVERY_TARGETS_FILE`。只读 JSON 文件含目标数组，每个目标需要唯一名称 name、平台 platform（feishu 或 wecom）、已授权的机器人 webhook 和 topics 字符串数组。链接回到登录后的报告；数据库留存每次投递结果，同一目标与版本不会重复发送。飞书文档导出需在 API 服务配置已有飞书应用凭据、`RESEARCH_FEISHU_DOCS_ENABLED=true` 和有写权限的目标目录 `RESEARCH_FEISHU_FOLDER_TOKEN`。网络超时后保留待核对状态。
- 按需查询会检索近 30 天 arXiv 论文和有推送更新的 GitHub 项目。互动线索最多 12 项，附原始出处。HN 分数使用 (点赞积分 + 2 × 评论数) / 5，GitHub 使用 22 × log10(累计 Stars + 10)，预测市场使用 15 × log10(累计成交量 + 1)。排名取整且上限为 100，缺失互动数据不参与。论文和政策按日期列在证据时间轴。
- 在研究后台打开一个专题，选择另一个已保存的专题，可生成单独的技术对比报告。两边分别保留渠道覆盖、原始引用及共同出处。点击专利发明人、IPC、政策发布单位等字段值，可按原始记录跳转至历史专题；同名人物仅表示各自记录中的署名。
- 预警误报和漏报的离线核算使用 `npm run signals:evaluate -- /path/to/labels.json`。JSON 数组的每一项包含 repo、start、end、布尔 expected 和人工标注依据 basis。时间用 UTC ISO 格式，左闭右开。同仓库窗口须互不重叠，样本应独立于预警记录选取并覆盖已运行监测的时段。命令只读对照数据库中实际预警，输出混淆矩阵、精确率、召回率及分歧记录。空分母返回 null。

## 团队工作区

升级时先执行数据库迁移，再更新 API、worker 与 Web。各服务更新完成后再签发团队凭据。原有运营报告继续归属站点；团队初始为空，管理员可在「设置 → 团队权限与月度预算」创建团队并设置其月度 Token 数。为每位成员分别签发只读或编辑凭据，经团队已有的安全渠道交付。原始凭据只在签发时显示，数据库保存摘要；撤销后新的请求和待执行任务会重新校验权限。生产通过 HTTPS 使用。

成员在 `/team` 登录，刷新或退出后需要重新输入凭据。两个团队可以订阅同一地址或基于同一公共刊物各自编辑；私有订阅和报告只进入所属团队。订阅支持有公网 HTTPS 地址的 RSS、Atom 和 Sitemap，发起研究时可同时选取最多四个订阅，每源最多取三条样本，时间标为采集观察时间。选定主题仍用于查询现有公开渠道和站点授权的共享 Techin 资料；仅把允许在团队间共享的资料放入站点历史库。团队正文、批注和私有订阅不会进入公开流或全站机器人推送。需要按团队控制站外数据权限时，请在授权范围内配置共享数据源。

月度预算按 UTC 自然月、每次付费请求创建回执尝试时归属，单位为输入与输出合计的 Token。worker 的 `TEAM_MODEL_TOKEN_CEILINGS` 为 JSON 对象，键为回执服务名与实际模型名（如 `llm/your-model`），值为供应商对此部署单次请求可计费的硬上界，需包括输入、推理和输出。向量检索使用另一个服务或模型时也要配置对应条目。未配置的模型不允许使用团队预算。上界须与实际网关或模型限制一致，不能使用平均耗量。

系统先在事务中预留整笔上界，再调用模型。余额低于本次上界时会提前拒绝，已有站点预算也继续生效。回执提供用量后按实数结算，释放差额；供应商明确拒绝且未计费时释放全部预留。无用量或结果不明时继续保留预留。重试复用成功回执不重复扣费。额度设为零可停止新增研究任务，降额不撤销已发出的请求。`GET /api/team` 返回该成员所属团队的月份、额度、已结算、预留和可用余额。各 `/api/team` 请求使用 `Authorization: Bearer <成员凭据>`，团队身份由服务端确定。

### 按研究问题挖掘信源

在「信源与监测 → 信源包」输入 2 至 300 字的问题，例如“英伟达 GPU 出口限制有哪些新变化？”。选择 AI 模式时仅将问题提交给团队模型，返回建议包名、产业、主体、主题词、观察方向及供人工核查的站外线索。可选「仅用本地数据」，模型不可用时也会自动用现有标签、实体与分词匹配。两种模式均不会调用元宝、alphaXiv 或访问候选网址。

推荐基于过去 90 天公开文章，每个来源最多 100 篇，按网址去重。可编辑关键词后重新匹配，核对分数、关联实体和样文。没有可核验的结果时请调整问题。站外线索需在核验中心人工提供并确认准确网址，再单独试采。

编辑成员逐个核验、选用来源后生成可编辑的草稿，点击「保存并监测」才会创建信源包。批准只对当前成员和该来源有效，既有监测保持原状。未核验或已搁置的来源不能新增关注，也不能通过来源 ID 或复用已关注记录加入新包。推荐和核验不改变公共采集计划。本次沿用现有任务队列和候选表，无新增迁移。

### 论文、仓库与报道的跨渠道研判

后台「信源中心 → 跨渠道研判」读取启用中的编辑类 RSS / Atom 信源，按报道日期分页。Latent Space 沿用已抽取的引用，其他订阅在后续采集时提取论文编号和 GitHub 仓库名。暂不解析只有项目昵称或没有链接的文章。未经核验的同篇引用不自动组成关系。

- 已有论文 × GitHub 预警可凭同一篇报道中的准确论文号与仓库名自动关联，展示原提交、近 7 天和此前 28 天的提交量。提交晚于报道的记录不用于解释当时情况。
- 其他候选由管理员选定一篇论文和一个仓库。确认后只查官方 arXiv 摘要页和 GitHub 默认分支截至报道时间的提交。核验论文版本日期、摘要或作者备注中的明确仓库链接、提交地址、完整 SHA 和时间。按 UTC 日期核对论文版本，日期相同时不能推断日内先后。
- 核验快照按资讯、论文和仓库去重并写入审计记录。报道修订、链接变化时原快照停止参与当前判断。页面读取不访问外网，核验不创建订阅、不调用模型、不计入新预警。历史代码活动不表明今日升温，引用仓库也不能证明完成复现。
- 点击证据链下的报告入口可带入主题、仓库和原始引用，提交报告时重新核对资讯版本。已生成报告保留当时的引用快照。团队「产业台账 → 跨渠道研判」只读当前公开报道，未发布和撤稿内容不进入该视图。

发布前先执行单表迁移 `0194_paper_news_checks.sql`，再更新服务。不需要新增服务器、后台任务或密钥。管理员单次核验受现有 `COLLECT_ENABLED` 开关约束。

### MIT News AI 与 The Next Platform 的备用索引

仅这两个已核验的来源可在原 RSS 地址启用 `config.publisherIndexes`。保留原信源 ID 和官方入口。每轮并行读取官方 RSS、Google News 站内检索和 Hacker News（Algolia）。官方 RSS 优先。仅有索引时，要求 Google News 的出版方及标题与唯一的原站直链匹配，按原站路径去重，保留所有匹配的 HN 讨论。在 `articles.raw.publisherEvidence` 查原文和索引证据。未解析的 Google 跳转只保留在本轮 `sources.cursor.publisherIndexes.pending`，不作为独立文章。投稿时间不代替发布时间，未取得正文时不生成正文。可关闭开关恢复普通 RSS。

GitHub Releases 仅针对同仓库标签页提取完整发布说明，允许短正文。纯标签页通过完整 SHA 核对官方提交说明，明确标为提交说明。查 `articles.raw.githubRelease` 的 `kind`、`release` 和 `commit`。无法核验时不使用导航文本填充正文。

已明确选择这两个源的个人全量信源包可查看双索引核验的「标题线索」。只展示原文链接、标题与发现时间，跳过撤回、人工干预和明确不相关的记录。线索不进入正式情报流、统计和日报。原文通过常规发布审核后沿用同一链接，停止展示单独的线索。

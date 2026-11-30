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

# TechinHOT 国内外多渠道监测与信源中控台升级包

采集服务与推送脚本独立运行。管理员可通过现有会话查询信源中心的数据。

## 包含文件清单
- `deploy/collectors/docker-compose.yml`
- `deploy/collectors/.env.collectors.example`
- `scripts/feeders/miniflux-feeder.ts`
- `industry/opml/techinhot-starter.opml`
- `database/migrations/0124_source_registry.sql` 至 `database/migrations/0133_v_source_7d_metrics.sql`，共 10 个迁移，由 `npm run db:migrate` 按文件名顺序执行。原始 SQL 保存在 `database/migrations/archive/20261130_source_hub.sql`。
- `apps/source-hub/prototype.html`

## 管理员只读 API

| GET 路径 | 返回内容 | 排序 |
| --- | --- | --- |
| `/api/admin/source-hub/sources` | 信源配置、状态和最近错误 | 信源 ID 升序 |
| `/api/admin/source-hub/sync-logs` | 每次同步的数量、耗时和错误详情 | 同步时间降序 |
| `/api/admin/source-hub/costs` | 每条成本记录的文章、模型、处理阶段、token 数和人民币金额 | 记账时间降序 |
| `/api/admin/source-hub/metrics` | 每个信源近 7 日的采集、推送、入选、token 和成本汇总 | 信源 ID 升序 |

四个接口均接受可选参数 `sourceId`，使用信源主档的数字 ID，例如 `GET /api/admin/source-hub/costs?sourceId=17&pageSize=20`。`page` 从 1 开始，`pageSize` 默认为 50，最大为 100。每页返回 `rows`、`page`、`pageSize` 和 `hasMore`。无匹配记录时返回空数组；近 7 日入选数为零时，单篇入选成本为 `null`。

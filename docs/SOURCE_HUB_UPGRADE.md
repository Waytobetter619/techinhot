# TechinHOT 国内外多渠道监测与信源中控台升级包

本升级包严格遵循「不侵入上游 AIHOT 核心引擎」原则，所有新增内容均位于独立目录中。

## 包含文件清单
- `deploy/collectors/docker-compose.yml`
- `deploy/collectors/.env.collectors.example`
- `scripts/feeders/miniflux-feeder.ts`
- `industry/opml/techinhot-starter.opml`
- `database/migrations/0124_source_registry.sql` 至 `database/migrations/0133_v_source_7d_metrics.sql`，共 10 个迁移，由 `npm run db:migrate` 按文件名顺序执行。原始 SQL 保存在 `database/migrations/archive/20261130_source_hub.sql`。
- `apps/source-hub/prototype.html`

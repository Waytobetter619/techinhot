# techin-feeder

按原文网站和发布时间将 Techin 静态产业舆情保存至独立的 PostgreSQL 历史表。接口为 `POST /api/ingest/history`。研究人员可按行业、网站、时间和原文链接核对历史材料。

## 运行

```bash
node --env-file=.env scripts/techin-feeder/techin-feeder.ts          # 常驻，每 15 分钟一轮
node --env-file=.env scripts/techin-feeder/techin-feeder.ts --once   # 只跑一轮（调试、配 Windows 计划任务用）
```

## 环境变量（都写进 .env，不要提交）

| 变量 | 默认 | 说明 |
|---|---|---|
| `TECHIN_TOKEN` | 必填 | Techin 多维分析 API Key（平台「消息中心」获取） |
| `TECHIN_BASE_URL` | `https://techin.hitech-data.cn` | Techin 服务地址 |
| `TECHIN_DATASET` | `产业舆情资讯` | 数据集标准名 |
| `TECHIN_HIGH_VALUE_ONLY` | `false` | 只接「高价值站点」标记的文章。**默认关**：实测高价值子集更新滞后约 10 天，回看窗口需要覆盖该子集的滞后期；子集还必须用布尔 `true` 过滤（字符串会报「数据连接异常」） |
| `TECHIN_REQUIRE_INDUSTRY` | `true` | 只接带产业分类标签的文章（实测与主库同步、日增约 165 条） |
| `TECHIN_INDUSTRY_WHITELIST` | 空 | 逗号分隔的产业白名单（如 `人工智能,半导体`），空 = 全部产业 |
| `FEEDER_INGEST_BASE` | `http://127.0.0.1:3001` | 本站 api 的地址 |
| `INGEST_TOKEN` | 必填 | 与 `.env` 推送接口的 token 一致（≥16 位） |
| `FEEDER_INTERVAL_MINUTES` | `15` | 常驻模式的轮询间隔 |
| `FEEDER_BACKLOG_WAIT_MINUTES` | `1` | 一轮取满、水位线之后还有积压时，隔多久接着取 |
| `FEEDER_RETRY_WAIT_MINUTES` | `5` | 一轮失败（接口报错等）后隔多久重试；失败时水位线不动，不会漏也不会重 |
| `FEEDER_MAX_PER_RUN` | `150` | 每轮最多推送多少条 |
| `FEEDER_BACKFILL_HOURS` | `48` | 首次运行往前回看多久（Techin 数据滞后 1–2 天，48h 正好接住最近一批；可按历史导入范围调大） |
| `TECHIN_SOURCE_PREFIX` | `techin` | 历史来源 ID 前缀（`techin-新浪网`） |
| `TECHIN_SOURCE_NAME_PREFIX` | `Techin舆情·` | 信源显示名前缀 |
| `FEEDER_STATE_FILE` | `.data/techin-feeder/state.json` | 水位线与数据集 ID 缓存 |

## 数据与升级

迁移先于 feeder 发布。每个网站每批最多 50 条，整轮确认成功后推进原有水位线。重复投递按网站和规范化 URL 去重。新增历史记录不参与热榜和模型队列。升级前已发布的文章和已有水位线保持原状。导入更早的档案时使用独立状态文件与相应的回看窗口。

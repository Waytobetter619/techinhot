// TrendRadar local storage: one output/news/YYYY-MM-DD.db per day, shared read-only.
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

interface TrendItem { id: number; title: string; platform_id: string; name: string; url: string; rank: number; first_crawl_time: string }
export async function syncTrend(news: string, state: DatabaseSync, api: string, token: string) {
  if (!token) throw new Error("缺少 INGEST_TOKEN");
  state.exec("CREATE TABLE IF NOT EXISTS positions (file TEXT PRIMARY KEY, last_id INTEGER NOT NULL)");
  const save = state.prepare("INSERT INTO positions VALUES (?,?) ON CONFLICT(file) DO UPDATE SET last_id=MAX(last_id,excluded.last_id)");
  for (const file of readdirSync(news).filter(f => /^\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort()) {
    const db = new DatabaseSync(join(news, file), { readOnly: true });
    try {
      let after = Number(state.prepare("SELECT last_id FROM positions WHERE file=?").get(file)?.last_id ?? 0);
      const read = db.prepare(`SELECT n.id,n.title,n.platform_id,p.name,n.rank,n.first_crawl_time,
        coalesce(nullif(n.url,''),n.mobile_url) AS url FROM news_items n JOIN platforms p ON p.id=n.platform_id
        WHERE n.id>? ORDER BY n.id LIMIT 50`);
      while (true) {
        const rows = read.all(after) as unknown as TrendItem[];
        if (!rows.length) break;
        const valid = rows.filter(r => r.title.trim() && /^https?:$/.test(URL.parse(r.url)?.protocol ?? ""));
        for (const [platform, group] of Map.groupBy(valid, row => row.platform_id)) {
          const items = group.map(r => ({ title: r.title, url: r.url, raw: { trendradar: {
            rank: r.rank, observedDay: file.slice(0, 10), firstCrawlTime: r.first_crawl_time,
          } } }));
          const res = await fetch(api.replace(/\/+$/, "") + "/api/ingest/items", { method: "POST", redirect: "error",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" }, signal: AbortSignal.timeout(30000),
            body: JSON.stringify({ sourceId: "trend-" + platform, sourceName: group[0]!.name, items }) });
          if (!res.ok || (await res.json() as { ok?: boolean }).ok !== true) throw new Error("TrendRadar 推送未确认 HTTP " + res.status);
        }
        after = rows.at(-1)!.id;
        save.run(file, after);
      }
    } finally { db.close(); }
  }
}

if (import.meta.main) {
  const dir = process.env.TREND_STATE_DIR || ".data/trend-feeder";
  mkdirSync(dir, { recursive: true });
  const state = new DatabaseSync(join(dir, "delivery.db"));
  try {
    do {
      try {
        await syncTrend(process.env.TREND_NEWS_DIR || "deploy/collectors/data/trendradar/news", state,
          process.env.TECHINHOT_API_URL || "http://localhost:3001", process.env.INGEST_TOKEN || "");
      } catch (error) {
        if (process.argv.includes("--once")) throw error;
        console.error(error);
      }
      if (process.argv.includes("--once")) break;
      await sleep(60000);
    } while (true);
  } finally { state.close(); }
}

/**
 * Miniflux -> TechinHOT 增量推送脚本
 * 运行方式: node --env-file=.env scripts/feeders/miniflux-feeder.ts
 */
interface MinifluxFeed {
  id: number; title: string; site_url: string; feed_url: string;
  category?: { id: number; title: string };
}
interface MinifluxEntry {
  id: number; title: string; url: string; content: string;
  published_at: string; author: string; feed: MinifluxFeed;
}
interface MinifluxEntriesResponse { total: number; entries: MinifluxEntry[]; }

const CONFIG = {
  minifluxUrl: (process.env.MINIFLUX_URL || 'http://localhost:8080').replace(/\/+$/, ''),
  minifluxApiKey: process.env.MINIFLUX_API_KEY || '',
  techinhotApiUrl: (process.env.TECHINHOT_API_URL || 'http://localhost:3001').replace(/\/+$/, ''),
  techinhotIngestPath: process.env.TECHINHOT_INGEST_PATH || '/api/ingest/items',
  streamUrl: process.env.FEEDER_STREAM_URL || "",
  ingestToken: process.env.INGEST_TOKEN || '',
  pollIntervalMs: Number(process.env.FEEDER_POLL_INTERVAL_MS || 5 * 60 * 1000),
  batchSize: Number(process.env.FEEDER_BATCH_SIZE || 50),
  whitelist: parseKeywords(process.env.FEEDER_WHITELIST || ''),
  blacklist: parseKeywords(process.env.FEEDER_BLACKLIST || '抽奖,广告,促销,优惠券,招聘启事,诚聘'),
  markFilteredAsRead: process.env.FEEDER_MARK_FILTERED_READ !== 'false',
};

function parseKeywords(raw: string): string[] {
  return raw.split(/[,，]/).map((k) => k.trim().toLowerCase()).filter(Boolean);
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ').trim();
}

function filterEntry(entry: MinifluxEntry, plainText: string): { pass: boolean; reason?: string } {
  if (!entry.title?.trim() || !/^https?:\/\//i.test(entry.url) || !URL.canParse(entry.url)) {
    return { pass: false, reason: '缺少文章标题或有效的 HTTP 地址' };
  }
  const corpus = `${entry.title} ${entry.feed.category?.title || ''} ${plainText}`.toLowerCase();
  for (const word of CONFIG.blacklist) {
    if (corpus.includes(word)) return { pass: false, reason: `命中黑名单: ${word}` };
  }
  if (CONFIG.whitelist.length > 0 && !CONFIG.whitelist.some((w) => corpus.includes(w))) {
    return { pass: false, reason: '未命中产业白名单' };
  }
  return { pass: true };
}

async function fetchUnreadEntries(): Promise<MinifluxEntry[]> {
  const url = `${CONFIG.minifluxUrl}/v1/entries?status=unread&order=published_at&direction=asc&limit=${CONFIG.batchSize}`;
  const res = await fetch(url, { headers: { 'X-Auth-Token': CONFIG.minifluxApiKey, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Miniflux 拉取失败 (${res.status}): ${await res.text()}`);
  return ((await res.json()) as MinifluxEntriesResponse).entries || [];
}

async function markEntriesAsRead(entryIds: number[]): Promise<void> {
  if (entryIds.length === 0) return;
  const res = await fetch(`${CONFIG.minifluxUrl}/v1/entries`, {
    method: 'PUT',
    headers: { 'X-Auth-Token': CONFIG.minifluxApiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry_ids: entryIds, status: 'read' }),
  });
  if (!res.ok) throw new Error(`Miniflux 标记已读失败 (${res.status}): ${await res.text()}`);
}

type FeedItem = { entry: MinifluxEntry; plainText: string };
// The ingest API accepts at most 50 items per request.
const MAX_INGEST_ITEMS = 50;

async function pushToTechinHot(feed: MinifluxFeed, items: FeedItem[], filteredIds: number[]): Promise<void | false> {
  const payload = {
      sourceId: `miniflux-${feed.id}`,
      sourceName: feed.title,
      miniflux: {
        feedUrl: feed.feed_url, siteUrl: feed.site_url, category: feed.category?.title,
        passedIds: items.map(({ entry }) => entry.id), filteredIds,
      },
      items: items.map(({ entry, plainText }) => ({
        title: entry.title, url: entry.url, content: plainText,
        publishedAt: entry.published_at, author: entry.author || entry.feed.title,
        sourceName: entry.feed.title, sourceUrl: entry.feed.site_url || entry.feed.feed_url,
        category: entry.feed.category?.title || '未分类',
      })),
    };
  const headers = { Authorization: "Bearer " + CONFIG.ingestToken, "Content-Type":"application/json" };
  if (CONFIG.streamUrl) {
    const ack = await fetch(CONFIG.techinhotApiUrl + "/api/ingest/miniflux/ack", {method:"POST",headers,redirect:"error",
      body:JSON.stringify({sourceId:payload.sourceId,ids:payload.miniflux.passedIds}),signal:AbortSignal.timeout(12000)});
    if (!ack.ok) throw new Error("读取入库回执失败 HTTP " + ack.status);
    if ((await ack.json()).received === true) return;
    const produced = await fetch(CONFIG.streamUrl, {method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{"Content-Type":"application/vnd.kafka.json.v2+json"},body:JSON.stringify({records:[{key:payload.sourceId,value:payload}]})});
    if (!produced.ok) throw new Error("Redpanda 写入失败 HTTP "+produced.status);
    const record = (await produced.json()).offsets?.[0];
    if (!record || record.error_code || !Number.isInteger(record.offset) || record.offset<0) throw new Error("Redpanda 未确认写入");
    // The broker is durable, but Miniflux marks read only after the ingest transaction commits.
    return false;
  }
  const res = await fetch(CONFIG.techinhotApiUrl + CONFIG.techinhotIngestPath, {method:"POST",headers,body:JSON.stringify(payload),redirect:"error"});
  if (!res.ok) throw new Error(`TechinHOT 推送失败 (${res.status}): ${await res.text()}`);
}

export async function runOnce(): Promise<void> {
  const entries = await fetchUnreadEntries();
  if (entries.length === 0) return console.log(`[${new Date().toISOString()}] 无新增未读文章`);
  let pushedCount = 0;
  let filteredCount = 0;
  for (const group of Map.groupBy(entries, (entry) => entry.feed.id).values()) {
    const feed = group[0]!.feed;
    try {
      for (let offset = 0; offset < group.length; offset += MAX_INGEST_ITEMS) {
        const batch = group.slice(offset, offset + MAX_INGEST_ITEMS);
        const passed: FeedItem[] = [];
        const filteredIds: number[] = [];
        for (const entry of batch) {
          const plainText = stripHtml(entry.content || '');
          if (CONFIG.streamUrl || filterEntry(entry, plainText).pass) passed.push({ entry, plainText });
          else filteredIds.push(entry.id);
        }
        if (await pushToTechinHot(feed, passed, filteredIds) === false) continue;
        pushedCount += passed.length;
        filteredCount += filteredIds.length;
        const readIds = CONFIG.markFilteredAsRead ? batch.map(entry => entry.id) : passed.map(({ entry }) => entry.id);
        await markEntriesAsRead(readIds);
      }
    } catch (error) {
      console.error(`Miniflux 信源 ${feed.id} 同步失败:`, error);
    }
  }
  console.log(`[${new Date().toISOString()}] 处理 ${entries.length} 篇 | 推送: ${pushedCount} | 过滤: ${filteredCount}`);
}

let isStopping = false;
async function main(): Promise<void> {
  if (!CONFIG.minifluxApiKey || !CONFIG.ingestToken) {
    console.error('缺少环境变量: MINIFLUX_API_KEY 或 INGEST_TOKEN');
    process.exit(1);
  }
  while (!isStopping) {
    try { await runOnce(); } catch (err) { console.error('执行异常:', err); }
    if (!isStopping) await new Promise((r) => setTimeout(r, CONFIG.pollIntervalMs));
  }
}
if (import.meta.main) {
  process.on('SIGINT', () => { isStopping = true; });
  process.on('SIGTERM', () => { isStopping = true; });
  await main();
}

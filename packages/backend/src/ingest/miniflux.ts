// Miniflux IDs survive unread retries and batch reshuffling. Count each fetched entry once,
// and allow an entry kept unread by a filter to become a delivered entry on a later pass.
import { z } from "zod";
import { sql } from "../db.ts";
import { normalizeUrl } from "../lib/url.ts";

const url = z.string().max(8192).refine((value) => normalizeUrl(value) !== null);
const ids = z.array(z.number().int().positive()).max(50);
export const minifluxReport = z.object({
  feedUrl: url, siteUrl: url.or(z.literal("")).optional(), category: z.string().optional(),
  passedIds: ids, filteredIds: ids,
});
type Report = z.infer<typeof minifluxReport>;

export async function receivedMinifluxEntries(source:string,ids:number[]) {
  const rows=await sql`SELECT e.entry_id FROM source_sync_entries e JOIN source_registry r ON r.id=e.source_id
    WHERE r.external_feed_id=${source} AND e.pushed AND e.entry_id=ANY(${ids}::bigint[])`;
  return ids.every(id=>rows.some(r=>Number(r.entry_id)===id));
}

export async function registerMinifluxSource(sourceId: string, name: string, report: Report) {
  return sql.begin(async tx => {
    // An operator may already have created the RSS registry row before enabling the feeder.
    await tx`UPDATE source_registry SET external_feed_id = ${sourceId}
      WHERE channel_type = 'rss' AND feed_url = ${report.feedUrl} AND external_feed_id IS NULL`;
    const [row] = await tx<{ id: number; status: string }[]>`INSERT INTO source_registry
      (name, channel_type, feed_url, site_url, external_feed_id, industry_tag)
      VALUES (${name}, 'rss', ${report.feedUrl}, ${report.siteUrl || null}, ${sourceId}, ${(report.category || "未分类").slice(0, 64)})
      ON CONFLICT (external_feed_id) WHERE external_feed_id LIKE 'miniflux-%' DO UPDATE SET
        name = excluded.name, feed_url = excluded.feed_url, site_url = excluded.site_url,
        industry_tag = excluded.industry_tag, updated_at = now()
      RETURNING id, status`;
    return row!;
  });
}

export async function finishMinifluxSync(sourceId: number, report: Report, durationMs: number) {
  await sql.begin(async tx => {
    // Serialize acknowledgements for this feed, including partially overlapping retries.
    await tx`SELECT id FROM source_registry WHERE id = ${sourceId} FOR UPDATE`;
    const entries = [
      ...report.passedIds.map(entry_id => ({ source_id: sourceId, entry_id, pushed: true })),
      ...report.filteredIds.map(entry_id => ({ source_id: sourceId, entry_id, pushed: false })),
    ];
    const fresh = await tx<{ pushed: boolean }[]>`INSERT INTO source_sync_entries ${tx(entries)}
      ON CONFLICT (source_id, entry_id) DO NOTHING RETURNING pushed`;
    const promoted = report.passedIds.length ? await tx`UPDATE source_sync_entries SET pushed = true
      WHERE source_id = ${sourceId} AND NOT pushed AND entry_id IN ${tx(report.passedIds)} RETURNING entry_id` : [];
    const filtered = fresh.filter(row => !row.pushed).length;
    const pushed = fresh.length - filtered + promoted.length;
    if (fresh.length || pushed) {
      await tx`INSERT INTO source_sync_logs (source_id, fetched_count, filtered_count, pushed_count, duration_ms, status)
        VALUES (${sourceId}, ${fresh.length}, ${filtered}, ${pushed}, ${durationMs}, 'success')`;
    }
    await tx`UPDATE source_registry SET last_checked_at = now(), updated_at = now(),
      last_article_at = CASE WHEN ${pushed}::int > 0 THEN now() ELSE last_article_at END,
      status = CASE WHEN status = 'error' THEN 'active' ELSE status END, error_msg = NULL, error_count = 0
      WHERE id = ${sourceId}`;
  });
}

export async function failMinifluxSync(sourceId: number, durationMs: number, detail: string) {
  await sql.begin(async tx => {
    await tx`UPDATE source_registry SET status = CASE WHEN status = 'paused' THEN status ELSE 'error' END,
      last_checked_at = now(), updated_at = now(), error_msg = ${detail}, error_count = error_count + 1 WHERE id = ${sourceId}`;
    await tx`INSERT INTO source_sync_logs (source_id, status, duration_ms, error_detail)
      VALUES (${sourceId}, 'failed', ${durationMs}, ${detail})`;
  });
}

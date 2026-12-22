// External collection reports (POST /api/ingest/items). Same identity rules and timeline
// rule as every other entrance: old or future-dated items and explicit backfill never count as
// today's news and are never pushed. Unknown sources are created isolated, awaiting an operator.
import { alphaSchema } from "../sources/references.ts";
import { emit } from "../modules.ts";
import { sql } from "../db.ts";
import { failMinifluxSync, finishMinifluxSync, minifluxReport, registerMinifluxSource } from "./miniflux.ts";
import { upsertMaterial } from "../content/materials.ts";
import { queueProcessing } from "../jobs/content.ts";
import { readPublicationDate } from "../sources/dates.ts";
import { normalizeUrl } from "../lib/url.ts";

export const MAX_ITEMS = 50;

export class IngestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface ItemIn {
  title?: unknown;
  url?: unknown;
  publishedAt?: unknown;
  author?: unknown;
  content?: unknown;
  raw?: { _aihot?: { backfill?: boolean; baseline?: boolean } } & Record<string, unknown>;
}

interface IngestBody { sourceId?: unknown; sourceName?: unknown; items?: unknown; miniflux?: unknown; }

export async function ingestItems(body: IngestBody): Promise<{ ok: true; created: number }> {
  const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
  const sourceName = typeof body.sourceName === "string" && body.sourceName.trim() ? body.sourceName.trim().slice(0, 200) : sourceId.slice(0, 120);
  const items = Array.isArray(body.items) ? (body.items as ItemIn[]) : [];
  if (!sourceId || (!items.length && body.miniflux === undefined)) throw new IngestError(400, "sourceId and items[] required");
  if (items.length > MAX_ITEMS) throw new IngestError(413, `items[] exceeds max ${MAX_ITEMS} per request`);
  if (body.miniflux === undefined) return ingestBatch(sourceId, sourceName, items);

  const parsed = minifluxReport.safeParse(body.miniflux);
  if (!/^miniflux-[1-9]\d{0,15}$/.test(sourceId) || !parsed.success || !Array.isArray(body.items)) throw new IngestError(400, "invalid Miniflux report");
  const report = parsed.data;
  const ids = [...report.passedIds, ...report.filteredIds];
  if (!ids.length || ids.length > MAX_ITEMS || items.length !== report.passedIds.length || new Set(ids).size !== ids.length) {
    throw new IngestError(400, "invalid Miniflux entry IDs or batch size");
  }
  if (items.some(item => !item || typeof item.title !== "string" || !item.title.trim() || typeof item.url !== "string" || !normalizeUrl(item.url))) {
    throw new IngestError(400, "Miniflux items require a title and an HTTP(S) URL");
  }

  const started = Date.now();
  const registry = await registerMinifluxSource(sourceId, sourceName, report).catch((error: unknown) => {
    if ((error as { code?: string })?.code === "23505") throw new IngestError(409, "feed URL already linked to another registry source");
    throw error;
  });
  if (registry.status === "paused") throw new IngestError(409, "source registry paused");
  try {
    const result = await ingestBatch(sourceId, sourceName, items);
    await finishMinifluxSync(registry.id, report, Date.now() - started);
    return result;
  } catch (error) {
    await failMinifluxSync(registry.id, Date.now() - started, error instanceof IngestError ? error.message : "ingest or sync bookkeeping failed");
    throw error;
  }
}

async function ingestBatch(sourceId: string, sourceName: string, items: ItemIn[]): Promise<{ ok: true; created: number }> {
  const [source] = await sql<{ id: string; participation_mode: string; enabled: boolean }[]>`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes, enabled, health, tags)
    VALUES (${sourceId.slice(0, 120)}, ${sourceName},
            'external', '{}'::jsonb, 'T2', 'isolated', 1440, true, 'ok', ${["ingest:auto-created"]})
    ON CONFLICT (id) DO UPDATE SET last_ok_at = now() WHERE sources.enabled
    RETURNING id, participation_mode, enabled`;
  if (!source) throw new IngestError(409, "source paused");

  if (sourceId === "arxiv-sanity") for (const item of items) {
    if (item?.raw?.alphaxiv === undefined) continue;
    const alpha = alphaSchema.safeParse(item.raw.alphaxiv);
    if (!alpha.success || item.url !== "https://arxiv.org/abs/" + alpha.data.id ||
        typeof item.title !== "string" || !item.title.trim()) throw new IngestError(400, "invalid alphaXiv paper");
  }
  const seen = new Set<string>();
  let created = 0;
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const title = typeof it.title === "string" ? it.title.trim() : "";
    const rawUrl = typeof it.url === "string" ? it.url.trim() : "";
    if (!title || !rawUrl) continue;
    const url = normalizeUrl(rawUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const publication = readPublicationDate(typeof it.publishedAt === "string" ? it.publishedAt : null, "+00:00");
    const content = typeof it.content === "string" ? it.content.trim().slice(0, 120_000) : "";
    const flags = it.raw?._aihot ?? {};
    const res = await upsertMaterial({
      sourceId: source!.id,
      // Normalize only for deduplication. Ownership needs the reported origin (including www and
      // scheme), and upsertMaterial already applies the common normalized identity rule.
      url: rawUrl,
      title,
      author: typeof it.author === "string" ? it.author.slice(0, 200) : null,
      ...(content ? { bodyText: content, bodyStatus: "ok" as const } : {}),
      ...publication,
      raw: it.raw ?? null,
      via: "ingest",
      backfill: flags.backfill ? "reported-backfill" : flags.baseline ? "reported-baseline" : null,
    });
    if (source.id === "arxiv-sanity" && it.raw?.alphaxiv && !res.created) {
      // An existing arXiv row may enter Hot later. Keep its original payload and newer observations.
      const alpha = alphaSchema.parse(it.raw.alphaxiv);
      await sql`UPDATE articles SET raw = jsonb_set(
          CASE WHEN jsonb_typeof(raw)='object' THEN raw ELSE '{}'::jsonb END,
          '{alphaxiv}', ${sql.json(alpha)})
        WHERE id=${res.articleId} AND source_id=${source.id}
        AND coalesce((raw->'alphaxiv'->>'observedAt')::timestamptz, '-infinity'::timestamptz) < ${alpha.observedAt}::timestamptz`;
    }
    await emit("feederItem", { articleId: res.articleId, sourceId: source.id, url: rawUrl, title,
      body: content, raw: it.raw, publishedAt: publication.publishedAt, backfill: res.backfill || !!flags.backfill || !!flags.baseline });
    if (res.created) created += 1;
    if (res.created || res.revised || res.processingNeeded) await queueProcessing(res.articleId);
  }
  await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now() WHERE id = ${source!.id}`;
  await sql`INSERT INTO ingest_events (client, kind, status, summary) VALUES ('ingest-items', 'items', 'ok', ${sql.json({ sourceId: source!.id, received: items.length, created })})`;
  return { ok: true, created };
}

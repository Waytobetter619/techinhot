// Historical observations have their own storage and never enter live publication or model queues.
import { z } from "zod";
import { sql } from "../db.ts";
import { normalizeUrl } from "../lib/url.ts";

export const historyBatch = z.object({
  sourceId: z.string().trim().min(1).max(200),
  items: z.array(z.object({
    url: z.string().max(2048).refine(url => !!normalizeUrl(url)),
    title: z.string().trim().min(1),
    publishedAt: z.iso.datetime({ offset: true }),
    raw: z.object({ techin: z.object({ site: z.string(), industries: z.string().optional() }) }),
  })).min(1).max(50),
});

export async function archiveHistory(input: z.infer<typeof historyBatch>) {
  return sql.begin(async tx => {
    let created = 0;
    for (const item of input.items) {
      const inserted = await tx`INSERT INTO techin_history (source_id, url_key, url, title, published_at, metadata)
        VALUES (${input.sourceId}, ${normalizeUrl(item.url)!}, ${item.url}, ${item.title}, ${item.publishedAt}, ${tx.json(item.raw.techin)})
        ON CONFLICT (source_id, url_key) DO NOTHING RETURNING url`;
      created += inserted.length;
    }
    return { ok: true, created };
  });
}

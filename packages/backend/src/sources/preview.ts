import type { AdminSourcePreview, BeforeJson } from "@aihot/contracts/admin";
import { sql } from "../db.ts";
import { fetchJsonList } from "./json-list.ts";
import { fetchRss } from "./rss.ts";
import { assertSupportedConfig } from "./config-keys.ts";
import { enrichDetails, listingEntries, storedDetails } from "./collect.ts";
import { filterPublicationWindow } from "./filters.ts";
import { FetchError, type Candidate, type SourceRow } from "./types.ts";
import { fetchWebList } from "./web-list.ts";
import { fetchXSearch } from "./x.ts";

export async function previewStoredSource(id: string): Promise<BeforeJson<AdminSourcePreview> | null> {
  const [source] = await sql<SourceRow[]>`SELECT * FROM sources WHERE id = ${id}`;
  return source ? previewSource(source) : null;
}

export async function previewSource(draft: Pick<SourceRow, "id" | "kind" | "config"> & Partial<SourceRow>): Promise<BeforeJson<AdminSourcePreview>> {
  const source = { name: draft.id, enabled: true, cursor: null, tier: "T2", participation_mode: "editorial", ...draft } as SourceRow;
  assertSupportedConfig(source.kind, source.config);
  const started = performance.now();
  let found;
  if (source.kind === "rss") found = (await fetchRss(source, { force: true })).candidates;
  else if (source.kind === "web_list") found = await fetchWebList(source);
  else if (source.kind === "json_list") found = await fetchJsonList(source);
  else if (source.kind === "x_search") found = (await fetchXSearch(source)).candidates;
  else throw new Error(`preview is not available for ${source.kind} sources`);
  // The listing and its detail pages as collection reads them, within the fixed publication boundary;
  // the limits of a first import and of later runs depend on the source's runs and are not previewed.
  let candidates = await listingEntries(source, found);
  const known = await storedDetails(candidates.map((c) => c.identityKey!));
  const admits = (c: Candidate) => filterPublicationWindow([c], source.config.publishedAfter).length > 0;
  const reads = await enrichDetails(candidates, source, known, { budget: Number(source.config.detail?.maxFetches ?? 0), datedOut: {}, retries: {}, admits });
  // A page that fails keeps its listing data, as in collection; when none can be read, the rules are what fails.
  if (reads.failures.length && reads.failures.length === reads.attempts) {
    throw new FetchError(`原文页全部读取失败（${reads.failures.length} 页）：${reads.failures.map((f) => `${f.url}（${f.error}）`).join("；")}`);
  }
  candidates = candidates.filter(admits);
  return {
    ms: Math.round(performance.now() - started),
    count: candidates.length,
    items: candidates.slice(0, 20).map((c) => ({ title: c.title, url: c.url, publishedAt: c.publishedAt?.toISOString() ?? null, excerpt: (c.excerpt ?? c.bodyText ?? "").slice(0, 200) })),
  };
}

import { sql } from "../db.ts";
import { audit, Conflict } from "../audit.ts";
import { deriveRule, readListing } from "./probe-gateway.ts";
import { renderedListing } from "./rendered-listing.ts";
import { fetchWebList } from "./web-list.ts";
import type { SourceRow } from "./types.ts";

export function classifyFault(message: string) {
  if (/\b401\b|expired cookie|login required|unauthorized/i.test(message)) return "auth_expired";
  if (/\b(403|429)\b|captcha|access denied/i.test(message)) return "access_limited";
  if (/no items matched \(html\)|selector returned 0 items/i.test(message)) return "dom_changed";
  return "other";
}

export async function healSource(id: string, actor: string, verifyCanary?: (candidate: SourceRow) => Promise<boolean>) {
  const [source] = await sql<(SourceRow & { last_error: string | null; updated_at: Date })[]>`
    SELECT * FROM sources WHERE id = ${id}`;
  if (!source) throw new Error("未知信源");
  const fault = classifyFault(source.last_error ?? "");
  if (!source.enabled || source.kind !== "web_list" || (fault !== "dom_changed" && !(verifyCanary && !source.last_error)) ||
      source.config.adapter || (source.config.parseMode ?? "html") !== "html")
    return { status: "review", fault, reason: source.last_error };
  const url = String(source.config.url);
  const html = source.config.browserless ? await renderedListing(url) : (await readListing(url)).html;
  const { rule } = await deriveRule(html, url, "source:" + id);
  const config = { ...source.config, ...rule };
  if (!rule.publishedAtSelector) delete config.publishedAtSelector;
  const samples = (await fetchWebList({ ...source, config })).filter(s => new URL(s.url).origin === new URL(url).origin && s.title.trim().length >= 4).slice(0, 3);
  if (samples.length < 2) throw new Error("采集器未能复核候选规则");
  if (verifyCanary && !await verifyCanary({...source,config})) return {status:"review",fault:"fields_missing",reason:"候选规则仍未通过字段巡检"};
  await sql.begin(async tx => {
    const changed = await tx`UPDATE sources SET config=${tx.json(config)}, updated_at=now(), next_fetch_at=now()
      WHERE id=${id} AND enabled AND kind='web_list' AND config=${tx.json(source.config)}
      AND last_error IS NOT DISTINCT FROM ${source.last_error} RETURNING id`;
    if (!changed.length) throw new Conflict("验证期间信源配置或故障状态已变更，请重新检查");
    await audit(actor, "source.heal", "source:" + id, "网页列表规则通过实页验证", source.config, config, { db: tx });
  });
  return { status: "rule_applied", fault, samples: samples.map(({ title, url }) => ({ title, url })) };
}

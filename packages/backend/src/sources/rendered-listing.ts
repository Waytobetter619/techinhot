// Only explicitly configured publisher origins may use the operator's isolated rendering service.
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
export function renderAllowed(url: string) {
  const origins = (process.env.SOURCE_RENDER_ORIGINS ?? "").split(",").map(s => s.trim());
  return !!process.env.SOURCE_RENDER_ENDPOINT && origins.includes(new URL(url).origin);
}

export async function renderedListing(url: string) {
  if (!renderAllowed(url)) throw new Error("网页渲染服务未授权该站点");
  const result = requireOk(await guardedFetch(process.env.SOURCE_RENDER_ENDPOINT!, {
    method: "POST", body: JSON.stringify({ url, gotoOptions: { waitUntil: "networkidle2", timeout: 18000 } }),
    headers: { "content-type": "application/json" }, timeoutMs: 22000, maxBytes: 2_000_000,
    privateFeedHost: true, maxRedirects: 0,
  }));
  return result.text();
}

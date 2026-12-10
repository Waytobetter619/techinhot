import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export interface Evidence {
  channel: string;
  title: string;
  at: string;
  reference: string;
  url?: string;
}

export interface ChannelResult {
  channel: string;
  evidence: Evidence[];
  status: "ok" | "unavailable" | "limited";
}

export function webAddress(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Provider did not supply a web address. */ }
  return undefined;
}

// Techin returns the selected fields as a Markdown table, followed by pagination and adjustments.
export function detailRows(text: string, fields: readonly string[]) {
  const lines = text.trim().split(/\r?\n/);
  const cells = (line: string) => line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, "|").trim());
  if (lines[0]?.trim().startsWith("|") !== true) {
    if (/^(?:No (?:rows|data|results)|未查询到|无数据|暂无数据)/i.test(text.trim())) return [];
    throw new Error("Techin 返回格式异常");
  }
  if (JSON.stringify(cells(lines[0])) !== JSON.stringify(fields)) throw new Error("Techin 字段不匹配");
  const rows: Record<string,string>[] = [];
  for (const line of lines.slice(2)) {
    if (!line.startsWith("|")) break;
    const values = cells(line);
    if (values.length !== fields.length) throw new Error("Techin 行字段不完整");
    rows.push(Object.fromEntries(fields.map((field, i) => [field, values[i]!])));
  }
  return rows;
}

const datasets = [
  { name: "招投标分析", title: "招投标公告标题", date: "招投标公告发布日期", ref: "项目编号" },
  { name: "产业政策分析", title: "政策标题", date: "发布日期", ref: "政策原文URL" },
  { name: "专利全景画像", title: "专利标题", date: "专利公开公告日", ref: "专利公开公告号" },
  { name: "企业全景画像", title: "企业名称", date: "成立日期", ref: "统一社会信用代码" },
];

export async function techinTimeline(topic: string, start: Date, end: Date, names?: string[]): Promise<ChannelResult[]> {
  const selected = datasets.filter(d => !names || names.includes(d.name));
  const unavailable = (channel: string): ChannelResult => ({ channel, status: "unavailable", evidence: [] });
  if (!process.env.TECHIN_MCP_URL || !process.env.TECHIN_MCP_API_KEY) return selected.map(d => unavailable(d.name));
  const client = new Client({ name: "techinhot-research", version: "1.0.0" });
  try {
    const url = new URL(process.env.TECHIN_MCP_URL);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Techin MCP requires HTTPS");
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { "X-Techin-Api-Key": process.env.TECHIN_MCP_API_KEY }, redirect: "error" },
    }), { timeout: 15000 });
    return await Promise.all(selected.map(async d => {
      try {
        const fields = [d.title, d.date, d.ref];
        const result = await client.callTool({ name: "query_detail", arguments: { dataset_name: d.name, fields,
          filters: [{ field: d.title, op: "like", value: topic }, { field: d.date, op: "between",
            value: [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)] }],
          sorts: [{ field: d.date, order: "desc" }], page: 1, page_size: 30 } }, { timeout: 25000 });
        if (result.isError) return unavailable(d.name);
        const table = (result.structuredContent as { result?: unknown } | undefined)?.result ?? result.content.find(c => c.type === "text")?.text;
        if (typeof table !== "string") return unavailable(d.name);
        const rows = detailRows(table, fields);
        const evidence = rows.flatMap(row => {
          const title = row[d.title]!, at = row[d.date]!, ref = row[d.ref]!;
          if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(at) || at < start.toISOString().slice(0,10) || at > end.toISOString().slice(0,10)) return [];
          return [{ channel: d.name, title, at, reference: ref && ref !== "-" ? ref : title,
            url: webAddress(ref) ?? (d.name === "专利全景画像" && /^[A-Z]{2}[A-Z\d]+$/.test(ref) ? "https://patents.google.com/patent/" + ref : undefined) }];
        });
        return { channel: d.name, evidence, status: rows.length === 30 ? "limited" : "ok" } satisfies ChannelResult;
      } catch { return unavailable(d.name); }
    }));
  } catch { return selected.map(d => unavailable(d.name)); }
  finally { await client.close(); }
}

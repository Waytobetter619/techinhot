import { sql } from "../db.ts";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export interface Evidence {
  excerpt?: string;
  channel: string;
  title: string;
  at: string;
  reference: string;
  url?: string;
  relations?: {field:string;value:string}[];
  engagement?:number;
}

export interface ChannelResult {
  channel: string;
  evidence: Evidence[];
  status: "ok" | "unavailable" | "limited";
}

// Substring search is intentionally broad upstream. Require both ends of a match
// to land on word boundaries before treating a title as evidence for a project.
const segmenter = new Intl.Segmenter("zh",{granularity:"word"});
export function mentionsTopic(title:string, topic:string) {
  const haystack = title.normalize("NFKC").toLowerCase();
  const needle = topic.normalize("NFKC").trim().toLowerCase();
  if (!needle) return false;
  const boundaries = new Set([...segmenter.segment(haystack)].map(s=>s.index));
  boundaries.add(haystack.length);
  for (const i of boundaries) if (haystack.startsWith(needle,i) && boundaries.has(i+needle.length)) return true;
  return false;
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

export interface Company {name:string; code:string; website?:string; aliases:string[]}
export async function companyRelations(company:Company,now:Date):Promise<ChannelResult> {
  const channel="企业集团图谱";
  const client=new Client({name:"techinhot-relations",version:"1.0.0"});
  try {
    await connect(client);
    const fields=["集团主体企业名称","企业集团名称","成员企业名称","成员企业统一社会信用代码","集团主体企业对成员企业的综合持股比例"];
    const result=await client.callTool({name:"query_detail",arguments:{dataset_name:channel,fields,filters:[
      {field:"成员企业统一社会信用代码",op:"=",value:company.code}],page:1,page_size:30}},{timeout:20000});
    const raw=result.content.find(c=>c.type==="text")?.text;
    if (result.isError || !raw) throw new Error("unavailable");
    const rows=detailRows(raw,fields);
    const evidence:Evidence[]=[];
    await sql.begin(async tx=>{
      for (const row of rows) {
        const [parent,group,member,code,share]=fields.map(f=>row[f]!);
        if (code!==company.code || !parent || !member || parent===member) continue;
        await tx`INSERT INTO company_relations(credit_code,parent,member,group_name,share,observed_on)
          VALUES(${code},${parent},${member},${group},${share},${now.toISOString().slice(0,10)}) ON CONFLICT DO NOTHING`;
      }
      const history=await tx`SELECT *,to_char(observed_on,'YYYY-MM-DD') AS observed,lag(share) OVER(PARTITION BY parent,group_name ORDER BY observed_on) AS previous
        FROM company_relations WHERE credit_code=${company.code} AND observed_on BETWEEN ${new Date(+now-1095*86400000)} AND ${now} ORDER BY observed_on DESC`;
      for (const r of history) if (r.previous!==r.share) evidence.push({channel,title:r.parent+" → "+r.member+" · 综合持股比例 "+r.share+
        (r.previous ? "（上次观察 "+r.previous+"）":""),at:r.observed,reference:r.group_name+" · "+company.code+" · 查询观察日"});
    });
    return {channel,status:rows.length===30?"limited":"ok",evidence};
  } catch {return {channel,status:"unavailable",evidence:[]};} finally {await client.close();}
}

export async function findCompany(topic:string): Promise<Company | null> {
  if (!process.env.TECHIN_MCP_URL || !process.env.TECHIN_MCP_API_KEY) return null;
  const client = new Client({name:"techinhot-company",version:"1.0.0"});
  try {
    await connect(client);
    const fields=["企业名称","企业简称","统一社会信用代码","最新网址","证券代码"];
    for (const key of ["企业名称","统一社会信用代码","证券代码","企业简称"]) {
      const result=await client.callTool({name:"query_detail",arguments:{dataset_name:"企业全景画像",fields,
        filters:[{field:key,op:"=",value:topic}],page:1,page_size:2}},{timeout:12000});
      if (result.isError) return null;
      const raw=result.content.find(c=>c.type==="text")?.text;
      if (!raw) continue;
      const rows = detailRows(raw,fields);
      if (rows.length>1) return null;
      const row=rows[0];
      if (row && row[key]?.toLowerCase() === topic.toLowerCase()) {
        const site=row["最新网址"]?.split(/[;；，,\s]/)[0] ?? "";
        const website = site.includes(".") ? webAddress(site.includes("://") ? site : "https://" + site) : undefined;
        return {name:row["企业名称"]!,code:row["统一社会信用代码"]!,website,aliases:[row["企业名称"],row["企业简称"]].filter((s):s is string=>!!s && s.length>=2 && s!=="null")};
      }
    }
    return null;
  } catch {return null;} finally {await client.close();}
}

async function connect(client:Client) {
  const url = new URL(process.env.TECHIN_MCP_URL!);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Techin MCP requires HTTPS");
  await client.connect(new StreamableHTTPClientTransport(url, {
    requestInit: {headers: {"X-Techin-Api-Key":process.env.TECHIN_MCP_API_KEY!},redirect:"error"},
  }), {timeout:15000});
}

// Each edge retains its source field and its parent evidence record. A name alone
// does not identify the same person across unrelated patents.
const relationFields:Record<string,string[]>={
  "专利全景画像":["发明人名称列表","第一专利权人名称","IPC主分类号"],
  "产业政策分析":["发布单位","政策关联产业链节点名称集合"],
  "招投标分析":["中标单位名称"],
  "投融资全景分析":["获投企业名称"],
};
export function evidenceRelations(row:Record<string,string>,fields:string[]) {
  return fields.flatMap(field=>{
    const raw=row[field]?.trim();
    if (!raw || ["-","null","[]","无","--"].includes(raw)) return [];
    let values=[raw];
    if (raw.startsWith("[")) {
      try {const list:unknown=JSON.parse(raw);if (Array.isArray(list)) values=list.filter(v=>typeof v==="string");}
      catch { /* Retain the provider's original group label. */ }
    } else if (field==="发明人名称列表") values=raw.split(/[;；、/]+/);
    else if (field.endsWith("列表") || field.endsWith("集合")) values=raw.split(/[;；、]+/);
    return [...new Set(values.map(s=>s.trim()).filter(Boolean))].map(value=>({field,value}));
  });
}

const datasets = [
  { name: "上市企业公告", title: "公告标题", date:"公告日期", ref:"下载源地址" },
  { name: "投融资全景分析", title:"投资事件名称", date:"投资日期", ref:"新闻来源链接" },
  { name: "招投标分析", title: "招投标公告标题", date: "招投标公告发布日期", ref: "项目编号" },
  { name: "产业政策分析", title: "政策标题", date: "发布日期", ref: "政策原文URL" },
  { name: "专利全景画像", title: "专利标题", date: "专利公开公告日", ref: "专利公开公告号" },
  { name: "企业全景画像", title: "企业名称", date: "成立日期", ref: "统一社会信用代码" },
];

export async function techinTimeline(topic: string, start: Date, end: Date, names?: string[], company?:Company|null): Promise<ChannelResult[]> {
  const selected = datasets.filter(d => !names || names.includes(d.name));
  const unavailable = (channel: string): ChannelResult => ({ channel, status: "unavailable", evidence: [] });
  if (!process.env.TECHIN_MCP_URL || !process.env.TECHIN_MCP_API_KEY) return selected.map(d => unavailable(d.name));
  const client = new Client({ name: "techinhot-research", version: "1.0.0" });
  try {
    await connect(client);
    return await Promise.all(selected.map(async d => {
      try {
        const ownerFields:Record<string,string>={"企业全景画像":"企业名称","招投标分析":"中标单位名称","专利全景画像":"第一专利权人名称","投融资全景分析":"获投企业名称"};
        const ownerField=company && ownerFields[d.name];
        const related=names ? [] : relationFields[d.name] ?? [];
        const fields = [d.title, d.date, d.ref,...related];
        const rows:Record<string,string>[]=[];
        let complete=false;
        for (let page=1;page <= (names ? 5 : 1);page++) {
          const result = await client.callTool({ name: "query_detail", arguments: { dataset_name: d.name, fields,
            filters: [{ field: ownerField || d.title, op: ownerField ? "=" : "like", value: ownerField ? company!.name : topic }, { field: d.date, op: "between",
            value: [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)] }],
            sorts: [{ field: d.date, order: "desc" }], page, page_size: 30 } }, { timeout: 25000 });
          if (result.isError) return unavailable(d.name);
          const table = (result.structuredContent as { result?: unknown } | undefined)?.result ?? result.content.find(c => c.type === "text")?.text;
          if (typeof table !== "string") return unavailable(d.name);
          const batch=detailRows(table, fields);
          rows.push(...batch);
          if (batch.length<30) {complete=true;break;}
        }
        const evidence = rows.flatMap(row => {
          const title = row[d.title]!, at = row[d.date]!, ref = row[d.ref]!;
          if (!title || (!ownerField && !mentionsTopic(title,topic)) || !/^\d{4}-\d{2}-\d{2}$/.test(at) || at < start.toISOString().slice(0,10) || at > end.toISOString().slice(0,10)) return [];
          return [{ channel: d.name, title, at, relations:evidenceRelations(row,related), reference: ref && ref !== "-" ? ref : title,
            url: webAddress(ref) ?? (d.name === "专利全景画像" && /^[A-Z]{2}[A-Z\d]+$/.test(ref) ? "https://patents.google.com/patent/" + ref : undefined) }];
        });
        return { channel: d.name, evidence, status: complete ? "ok" : "limited" } satisfies ChannelResult;
      } catch { return unavailable(d.name); }
    }));
  } catch { return selected.map(d => unavailable(d.name)); }
  finally { await client.close(); }
}

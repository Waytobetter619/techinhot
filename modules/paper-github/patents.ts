// Count dated Techin publications for explicitly mapped project names in patent titles.
import { z } from "zod";

const DAY = 86_400_000;
const datasetName = "专利全景画像";
const fields = ["public_announcement_number", "public_announcement_date", "patent_title", "application_number"];
const pageSchema = z.object({
  columns: z.array(z.object({ name: z.string() })), rows: z.array(z.array(z.unknown())), has_next: z.boolean(),
});
const watchSchema = z.record(z.string().regex(/^[a-z\d-]+\/[a-z\d._-]+$/i), z.string().trim().min(3).max(80).regex(/^[\p{L}\d][\p{L}\d .+#-]*$/u));
export type Patent = { publication: string; application: string; date: string; title: string };
export type PatentWindow = { recent: Patent[]; prior: number };

export function patentProjects(): Map<string,string> {
  const config = watchSchema.parse(JSON.parse(process.env.PATENT_PROJECTS_JSON || "{}"));
  const projects = new Map<string,string>();
  const terms = new Set<string>();
  for (const [repo, term] of Object.entries(config)) {
    if (terms.has(term.toLowerCase()) || projects.has(repo.toLowerCase())) throw new Error("Ambiguous PATENT_PROJECTS_JSON mapping");
    terms.add(term.toLowerCase());
    projects.set(repo.toLowerCase(),term);
  }
  return projects;
}

async function api(path: string, body?: unknown): Promise<unknown> {
  const token = process.env.TECHIN_TOKEN?.trim();
  if (!token) throw new Error("专利采集缺少 TECHIN_TOKEN");
  const base = process.env.TECHIN_BASE_URL || "https://techin.hitech-data.cn";
  const response = await fetch(new URL(path,base), { method: body ? "POST" : "GET", redirect: "error",
    headers: { apikey: token, Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error("Techin HTTP " + response.status);
  const result = await response.json();
  if (result && typeof result === "object" && "code" in result && result.code) throw new Error("Techin patent query rejected");
  return result;
}

export async function patentActivity(term: string, now: Date, request = api): Promise<PatentWindow> {
  const catalog = z.object({ items: z.array(z.object({ name: z.string(), id: z.union([z.string(),z.number()]) })) })
    .parse(await request("/api/v1/datasets?" + new URLSearchParams({ search: datasetName, page: "1", page_size: "20" })));
  const dataset = catalog.items.find(item => item.name === datasetName);
  if (!dataset) throw new Error("专利全景画像不可用");

  const start = +now - 35 * DAY;
  const boundary = +now - 7 * DAY;
  const day = (ms: number) => new Date(ms).toISOString().slice(0,10);
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exactName = new RegExp("(?<![a-z0-9_])" + literal + "(?![a-z0-9_])", "iu");
  const applications = new Map<string,Patent>();
  for (let page=1; page<=10; page++) {
    const result = pageSchema.parse(await request("/api/v1/query/detail", {
      dataset_id: dataset.id, fields, filters: [
        { field: "patent_title", op: "like", value: "%" + term + "%" },
        { field: "public_announcement_date", op: "between", value: [day(start),day(+now)] },
      ], sorts: [{field:"public_announcement_date",order:"asc"},{field:"public_announcement_number",order:"asc"}],
      page: { page, page_size: 50 },
    }));
    const cols = fields.map(name => result.columns.findIndex(col => col.name === name));
    if (cols.includes(-1) || result.has_next && !result.rows.length) throw new Error("Incomplete Techin patent page");
    for (const row of result.rows) {
      const [publication,date,title,application] = cols.map(i => String(row[i] ?? "").trim());
      if (!publication || !/^[A-Z]{2}[A-Z0-9]{3,28}$/.test(publication) || !application || !title ||
          !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || day(Date.parse(date)) !== date)
        throw new Error("Invalid Techin patent observation");
      if (Date.parse(date) <= start || Date.parse(date) > +now || !exactName.test(title)) continue;
      // Keep the first publication per application within the entire window, including its baseline.
      const key = application.toUpperCase().replace(/[\s.\-]/g,"");
      if (!key) throw new Error("Invalid application number");
      const old = applications.get(key);
      if (!old || date < old.date || (date === old.date && publication < old.publication))
        applications.set(key,{ publication, application: key, date, title });
    }
    if (!result.has_next) {
      const recent = [...applications.values()].filter(p => Date.parse(p.date) > boundary);
      return { recent, prior: applications.size - recent.length };
    }
  }
  throw new Error("Incomplete patent window (more than 500 publications)");
}

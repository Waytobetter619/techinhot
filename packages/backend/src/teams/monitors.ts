import { sql, type Db } from "../db.ts";
import { config } from "../config.ts";
import { Conflict } from "../audit.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { sha256 } from "../lib/ids.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";
import { readListing } from "../sources/probe-gateway.ts";
import { poolPreview } from "../publication/monitor.ts";
import { teamBilling } from "./budget.ts";
import { extract, inspectAddress, type Plan } from "./intake.ts";

export type Investigation = { member:string; team:string } & (
  {kind:"preview";url:string;intent:string} | {kind:"lookup";query:string;provider:"yuanbao"|"weknora"}
);
export type Preview = Awaited<ReturnType<typeof inspectAddress>> | NonNullable<Awaited<ReturnType<typeof poolPreview>>>;

export async function preview(job:Extract<Investigation,{kind:"preview"}>) {
  const existing = !job.intent && await poolPreview(job.url);
  return existing || teamBilling.run(job.team,()=>inspectAddress(job));
}

export async function follow(member:string, kind:"topic"|"source", value:string) {
  const [row] = await sql`INSERT INTO member_watches(member_id,kind,watch_key,name,source_id)
    SELECT ${member},${kind},${kind==="source" ? value : value.toLowerCase()},coalesce(s.name,${value}),s.id
    FROM (VALUES(1)) AS v(n) LEFT JOIN sources s ON ${kind==="source"} AND s.id=${value}
      AND s.enabled AND s.participation_mode='editorial'
    WHERE ${kind==="topic"} OR s.id IS NOT NULL
    ON CONFLICT(member_id,kind,watch_key) DO UPDATE SET name=excluded.name RETURNING id`;
  return row;
}

function queueWatch(id:string,tx?:Db) {
  return enqueue(QUEUES.monitor,{id},{singletonKey:id},tx);
}
export async function confirm(member:string,url:string,proposal:Preview) {
  if (!proposal.matched) throw new Conflict("没有符合需求的样本，请调整需求后重新试采");
  if ("sourceId" in proposal) return follow(member,"source",proposal.sourceId);
  return sql.begin(async tx=>{
    const key = sha256(JSON.stringify([url,proposal.plan.include,proposal.plan.exclude,proposal.plan.mode]));
    const [row] = await tx`INSERT INTO member_watches(member_id,kind,watch_key,name,plan,next_run)
      VALUES(${member},'address',${key},${proposal.name},${tx.json(proposal.plan)},now())
      ON CONFLICT(member_id,kind,watch_key) DO UPDATE SET plan=excluded.plan,name=excluded.name,next_run=now()
      RETURNING id`;
    await queueWatch(row!.id,tx);
    return row;
  });
}

export async function scheduleWatches() {
  const due = await sql`SELECT w.id FROM member_watches w JOIN team_members m ON m.id=w.member_id
    WHERE m.revoked_at IS NULL AND m.role='editor' AND w.next_run<=now() ORDER BY w.next_run LIMIT 100`;
  for (const row of due) await queueWatch(row.id);
}

export async function collectWatch(id:string,read=readListing) {
  if (config.allowPrivateNetworkFetch) throw new Error("需要公网地址检查");
  const [watch] = await sql<{plan:Plan}[]>`SELECT w.plan FROM member_watches w JOIN team_members m ON m.id=w.member_id
    WHERE w.id=${id} AND m.revoked_at IS NULL AND m.role='editor' AND w.next_run<=now()`;
  if (!watch) return;
  let items;
  try {
    items = extract(await read(watch.plan.target),watch.plan).matched;
  } catch {
    await sql`UPDATE member_watches SET failures=failures+1,
      next_run=now()+interval '10 minutes'*power(2,least(failures,6)) WHERE id=${id} AND next_run<=now()`;
    return {failed:true};
  }
  const records = items.map(item=>({...item,key:sha256(identityKeyForUrl(item.url)!),digest:sha256(JSON.stringify([item.title,item.excerpt,item.published]))}));
  return sql.begin(async tx=>{
    // Lock after I/O, then recheck permissions, freshness and plan to discard obsolete responses.
    const [current] = await tx`SELECT w.id FROM member_watches w JOIN team_members m ON m.id=w.member_id
      WHERE w.id=${id} AND w.next_run<=now() AND w.plan=${tx.json(watch.plan)}
        AND m.revoked_at IS NULL AND m.role='editor' FOR UPDATE OF w`;
    if (!current) return;
    const changed = await tx`INSERT INTO watch_evidence(watch_id,url_key,revision,title,url,excerpt,published_at,digest)
      SELECT ${id},x.key,coalesce(old.revision,0)+1,x.title,x.url,x.excerpt,x.published,x.digest
      FROM jsonb_to_recordset(${tx.json(records)}::jsonb) x(key text,title text,url text,excerpt text,published timestamptz,digest text)
      LEFT JOIN LATERAL (SELECT revision,digest FROM watch_evidence WHERE watch_id=${id} AND url_key=x.key ORDER BY revision DESC LIMIT 1) old ON true
      WHERE x.digest IS DISTINCT FROM old.digest`;
    await tx`UPDATE member_watches SET last_ok=now(),next_run=now()+interval '30 minutes',failures=0 WHERE id=${id}`;
    return {changed:changed.count};
  });
}

export function watches(member:string) {
  return sql`SELECT w.id,w.kind,w.name,w.source_id,w.last_ok,w.next_run,w.failures,w.plan->'include' AS terms,
    w.plan->'exclude' AS exclusions,w.created_at,n.body,coalesce(n.version,0) AS version
    FROM member_watches w LEFT JOIN LATERAL (SELECT body,version FROM watch_notes
      WHERE watch_id=w.id ORDER BY version DESC LIMIT 1) n ON true
    WHERE w.member_id=${member} ORDER BY w.created_at DESC,w.id`;
}

export async function saveNote(member:string,id:string,version:number,body:string) {
  return sql.begin(async tx=>{
    if (!(await tx`SELECT id FROM member_watches WHERE id=${id} AND member_id=${member} FOR UPDATE`).length) return null;
    const [note] = await tx`INSERT INTO watch_notes(watch_id,version,body) SELECT ${id},${version+1},${body}
      WHERE (SELECT coalesce(max(version),0) FROM watch_notes WHERE watch_id=${id})=${version} RETURNING version`;
    if (!note) throw new Conflict("笔记已更新，请刷新后重新编辑");
    return note;
  });
}

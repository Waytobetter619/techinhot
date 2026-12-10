import { AsyncLocalStorage } from "node:async_hooks";
import { sql, type Db } from "../db.ts";

export const teamBilling = new AsyncLocalStorage<string|undefined>();
export class TeamBudgetError extends Error {}

const month = () => sql`date_trunc('month', now() AT TIME ZONE 'UTC')::date`;

export async function teamBalance(team: string, db: Db = sql) {
  const [row] = await db<{ monthly_tokens:number; spent:number; held:number; month:string }[]>`
    SELECT t.monthly_tokens, to_char(${month()},'YYYY-MM') AS month,
      coalesce(sum(a.charged),0)::bigint AS spent,
      coalesce(sum(a.reserved) FILTER (WHERE a.charged IS NULL),0)::bigint AS held
    FROM teams t LEFT JOIN team_token_attempts a ON a.team_id=t.id AND a.month=${month()}
    WHERE t.id=${team} GROUP BY t.id`;
  if (!row) throw new Error("未知团队");
  return {...row, remaining: Math.max(0,row.monthly_tokens-row.spent-row.held)};
}

// A deployment-supplied upper bound on the provider's billable tokens in ONE
// request (input, reasoning and output). Unknown providers cannot spend team funds.
export async function reserveTeamAttempt(db: Db, team: string, service:string, model:string|null|undefined, attemptId:number) {
  const caps: Record<string,unknown> = JSON.parse(process.env.TEAM_MODEL_TOKEN_CEILINGS || "{}");
  const cap = caps?.[service + "/" + (model ?? "")];
  if (typeof cap !== "number" || !Number.isSafeInteger(cap) || cap < 1)
    throw new TeamBudgetError("此模型尚未配置单次计费 Token 上界");
  // Serialises concurrent admissions (including different services) and budget edits.
  await db`SELECT id FROM teams WHERE id=${team} FOR UPDATE`;
  const balance = await teamBalance(team, db);
  if (cap > balance.remaining) throw new TeamBudgetError("团队本月可用 Token 不足");
  await db`INSERT INTO team_token_attempts(attempt_id,team_id,month,reserved)
    VALUES(${attemptId},${team},${month()},${cap})`;
}

export function billedTokens(usage: Record<string,unknown> | null | undefined) {
  const valid=(v:unknown):v is number=>typeof v==="number" && Number.isSafeInteger(v) && v>=0;
  if (!usage) return null;
  const {total_tokens: total,prompt_tokens: input,completion_tokens: output}=usage;
  if (valid(total)) return Math.max(total,(valid(input)?input:0)+(valid(output)?output:0));
  return valid(input) && valid(output) ? input+output : null;
}

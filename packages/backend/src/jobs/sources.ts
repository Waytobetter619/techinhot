import {scanMethods} from "../research/methods.ts";
// Collection jobs: per-source fetch runs and body extraction before analysis.
import type { PgBoss } from "pg-boss";
import { dajialaConfigured } from "../providers/dajiala.ts";
import { collectSource, collectXShard } from "../sources/collect.ts";
import { checkMpAccount } from "../sources/mp.ts";
import { healSource } from "../sources/self-healing-agent.ts";
import { probeSource } from "../sources/probe-gateway.ts";
import { evaluateProject } from "../research/project-worker.ts";
import { createResearch } from "../research/reports.ts";
import { QUEUES, work } from "./queue.ts";
import { collectWatch } from "../teams/monitors.ts";
import { investigate } from "../teams/discovery.ts";
import { registerExtractionJobs } from "./content.ts";

export async function registerSourceJobs(boss: PgBoss) {
  await work(boss, QUEUES.investigate, { localConcurrency: 2, pollingIntervalSeconds: 1 }, investigate);
  await work(boss, QUEUES.monitor, { localConcurrency: 4, pollingIntervalSeconds: 2 }, async ({id}) => {
    if (process.env.COLLECT_ENABLED === "true") return collectWatch(id);
  });
  await work(boss, QUEUES.inspectSource, { localConcurrency: 1, pollingIntervalSeconds: 1 }, job =>
    {
      if (job.kind === "methods") return scanMethods(job.query,true);
      if (job.kind === "project") return evaluateProject(job);
      if (job.kind === "research") {
        if (process.env.COLLECT_ENABLED !== "true") throw new Error("请先启用采集，再发起跨渠道侦察");
        return createResearch(job);
      }
      return job.kind === "probe" ? probeSource(job.input) : healSource(job.sourceId, job.actor);
    });
  await work(boss, QUEUES.fetchSource, { localConcurrency: 8, pollingIntervalSeconds: 2 }, ({ sourceId, force }) => collectSource(sourceId, { force }));
  // One search per shard of X accounts; every SocialData caller shares its per-minute budget.
  await work(boss, QUEUES.fetchXShard, { localConcurrency: 2, pollingIntervalSeconds: 2 }, ({ key, sourceIds }) => collectXShard(key, sourceIds));
  // WeChat accounts through Dajiala, only when it is configured (as their scheduled checks); it allows a
  // few requests per second, and two accounts at a time stays well under it.
  if (dajialaConfigured()) await work(boss, QUEUES.mpCheck, { localConcurrency: 2, pollingIntervalSeconds: 2 }, ({ sourceId, reason }) => checkMpAccount(sourceId, reason ?? "schedule"));
  await registerExtractionJobs(boss);
}

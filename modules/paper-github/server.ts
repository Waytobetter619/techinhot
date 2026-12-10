import type { ServerModule } from "@aihot/backend/modules";
import { evaluateOutcomes } from "./outcomes.ts";
import { recordPaperMention, scanPaperGithub } from "./signals.ts";

export const paperGithub: ServerModule = {
  name: "paper-github",
  on: { feederItem: recordPaperMention },
  schedules: [{
    name: "signals.paper-github", cron: "*/15 * * * *",
    when: () => process.env.COLLECT_ENABLED === "true",
    run: () => scanPaperGithub(),
  }, {name:"signals.outcomes",cron:"40 5 * * *",when:()=>process.env.COLLECT_ENABLED==="true",run:()=>evaluateOutcomes()}],
};

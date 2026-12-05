import type { ServerModule } from "@aihot/backend/modules";
import { recordPaperMention, scanPaperGithub } from "./signals.ts";

export const paperGithub: ServerModule = {
  name: "paper-github",
  on: { feederItem: recordPaperMention },
  schedules: [{
    name: "signals.paper-github", cron: "*/15 * * * *",
    when: () => process.env.COLLECT_ENABLED === "true",
    run: () => scanPaperGithub(),
  }],
};

import { ActivityIcon, InfoIcon } from "lucide-react";

import type { Block, ThreadBlock, UiModule } from "../../ui/registry";
import { ActivityPanel } from "./ActivityPanel";
import { ThreadPanel } from "./ThreadPanel";

export const insightsModule: UiModule = {
  id: "insights",
  activate(ui) {
    const panel = (id: string, title: string, order: number, icon: Block["icon"], render: ThreadBlock["render"]) =>
      ui.block({ id, title, scope: "thread", placement: { slot: "thread.panel", order }, icon, render });
    panel("insights.activity", "Activity", 10, ActivityIcon, ActivityPanel);
    // Replaces `insights.details`, `mcp.panel` and `skills.panel` (see `RETIRED_BLOCKS`).
    panel("insights.thread", "Thread info", 20, InfoIcon, ThreadPanel);
  },
};

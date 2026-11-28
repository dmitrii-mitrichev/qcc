// The side panel's built-in tabs: what the agent did, and the thread's own
// settings (where it works, its session, its MCP servers and skills) in one place.

import type { ThreadBlock, UiModule } from "../../ui/registry";
import { ActivityPanel } from "./ActivityPanel";
import { ThreadPanel } from "./ThreadPanel";

export const insightsModule: UiModule = {
  id: "insights",
  activate(ui) {
    const panel = (id: string, title: string, order: number, render: ThreadBlock["render"]) =>
      ui.block({ id, title, scope: "thread", placement: { slot: "thread.panel", order }, render });
    panel("insights.activity", "Activity", 10, ActivityPanel);
    // Took the place of `insights.details`, `mcp.panel` and `skills.panel` (see `RETIRED_BLOCKS`).
    panel("insights.thread", "Thread", 20, ThreadPanel);
  },
};

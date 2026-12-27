import { ActivityIcon, InfoIcon } from "lucide-react";

import type { UiModule } from "../../ui/registry";
import { ActivityPanel } from "./ActivityPanel";
import { SummaryPanel } from "./SummaryPanel";
import { ThreadPanel } from "./ThreadPanel";

export const insightsModule: UiModule = {
  id: "insights",
  activate(ui) {
    ui.block({
      id: "thread.summary",
      title: "Summary",
      hint: "The thread at a glance: its state, context, work, MCP servers and folder",
      scope: "thread",
      placement: { slot: "thread.panel", order: -10 },
      icon: InfoIcon,
      render: SummaryPanel,
    });
    ui.block({
      id: "insights.activity",
      title: "Activity",
      hint: "Turns, commands and tools of the thread, counted",
      scope: "thread",
      placement: { slot: "thread.panel", order: 70 },
      icon: ActivityIcon,
      menu: { linked: true },
      render: ActivityPanel,
    });
    // The summary has all of it; offered to who wants it in a place of its own.
    ui.block({
      id: "insights.thread",
      title: "Thread info",
      hint: "The folder, ids and MCP servers of the thread",
      scope: "thread",
      placement: { slot: null, order: 0 },
      icon: InfoIcon,
      menu: { linked: true },
      render: ThreadPanel,
    });
  },
};

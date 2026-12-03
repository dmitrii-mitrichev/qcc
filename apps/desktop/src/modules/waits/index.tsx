// What the agent waits on in the background (Claude Code's background commands,
// monitors, sub-agents, wakeups and scheduled prompts; Codex's sleep): pinned over
// the composer while there is any, and marked wherever the thread is listed, so an
// idle thread that will come back on its own does not pass for a finished one.

import { HourglassIcon } from "lucide-react";

import { showsWaits } from "../../state/waits";
import type { UiModule } from "../../ui/registry";
import { WaitsBadge, WaitsPanel, WaitsSummary } from "./WaitsViews";

export const waitsModule: UiModule = {
  id: "waits",
  activate(ui) {
    ui.block({
      id: "waits.list",
      title: "Waiting on",
      hint: "Background work and timers the agent waits on, and when they fire",
      scope: "thread",
      placement: { slot: "thread.dock", order: 1 },
      icon: HourglassIcon,
      when: ({ thread }) => showsWaits(thread),
      render: WaitsPanel,
      summary: WaitsSummary,
    });
    ui.threadBadge({
      id: "waits.next",
      order: 1,
      when: showsWaits,
      render: WaitsBadge,
    });
  },
};

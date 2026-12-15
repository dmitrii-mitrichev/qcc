// What a thread does in the background, in one line over the composer: the threads it starts
// and waits on, its worktree being made, the agent's own background tasks.

import { ActivityIcon } from "lucide-react";

import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { ActivityBar, ActivitySummary, activitiesNow } from "./ActivityBar";

export const activityModule: UiModule = {
  id: "activity",
  activate(ui) {
    ui.block({
      id: "activity.bar",
      title: "Background activity",
      hint: "Subthreads being started or waited on, a worktree being made, and the agent's background tasks",
      scope: "thread",
      // Last over the composer: it is about what the agent does right now.
      placement: { slot: "thread.dock", order: 10 },
      icon: ActivityIcon,
      when: (context) => activitiesNow(context, store().getState().threads).length > 0,
      render: ActivityBar,
      summary: ActivitySummary,
    });
  },
};

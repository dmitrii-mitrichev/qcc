// Marked wherever the thread is listed so an idle thread that will come back on its
// own does not pass for a finished one. Over the composer the waits are drawn by the
// activity bar (`modules/activity`).

import { showsWaits } from "../../state/waits";
import type { UiModule } from "../../ui/registry";
import { WaitsBadge } from "./WaitsViews";

export const waitsModule: UiModule = {
  id: "waits",
  activate(ui) {
    ui.threadBadge({
      id: "waits.next",
      order: 1,
      when: showsWaits,
      render: WaitsBadge,
    });
  },
};

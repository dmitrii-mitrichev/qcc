// Commands about the tabs a user opened in a thread's view (files, diffs): close
// the one shown (Ctrl+W), or all of them. The tab bar itself is the shell's.

import { isOpenTabId, tabsOf } from "../../state/openTabs";
import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";

/** The open tab the selected thread shows, if it shows one. */
function shownOpenTab(): { threadId: string; id: string } | null {
  const { selected, threadTabs } = store().getState();
  if (!selected) return null;
  const { active } = tabsOf(threadTabs, selected);
  return active !== null && isOpenTabId(active) ? { threadId: selected, id: active } : null;
}

export const tabsModule: UiModule = {
  id: "core.tabs",
  activate(ui) {
    ui.command({
      id: "tabs.close",
      title: "Close the tab",
      shortcut: "Ctrl+W",
      enabled: () => shownOpenTab() !== null,
      run: () => {
        const shown = shownOpenTab();
        if (shown) store().closeTabs(shown.threadId, [shown.id]);
      },
    });
    ui.command({
      id: "tabs.close-all",
      title: "Close all open tabs of the thread",
      enabled: () => {
        const { selected, threadTabs } = store().getState();
        return selected !== null && tabsOf(threadTabs, selected).open.length > 0;
      },
      run: () => {
        const { selected } = store().getState();
        if (selected) store().closeAllTabs(selected);
      },
    });
  },
};

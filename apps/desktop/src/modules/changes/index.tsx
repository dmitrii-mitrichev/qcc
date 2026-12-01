// What the agent changed in its working directory: in full as a tab, and beside the
// timeline in the side panel, and the diff of one file in a tab of its own. A thread in an environment shows what it changed
// there; a thread in a directory of its own, what is uncommitted in it.

import { FileDiffIcon } from "lucide-react";

import { changesShown } from "../../state/selectors";
import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { baseName } from "../../util/format";
import { ChangesPanel } from "./ChangesPanel";
import { ChangesView } from "./ChangesView";
import { DiffTab, type DiffTabParams } from "./DiffTab";
import { DIFF_TAB } from "./FileHeadActions";
import { openChangesAt } from "./focus";

export const changesModule: UiModule = {
  id: "core.changes",
  activate(ui) {
    ui.block({
      id: "changes",
      title: "Changes",
      hint: "The diff of the thread's work in full",
      scope: "thread",
      placement: { slot: "thread.tabs", order: 10 },
      when: ({ thread }) => changesShown(thread, store().getState().allPlugins),
      render: ({ thread }) => <ChangesView thread={thread} />,
    });
    // The same changes, compact: a list of files to keep in view beside the timeline.
    ui.block({
      id: "changes.panel",
      title: "Changes",
      hint: "The files the thread changed, compact",
      scope: "thread",
      placement: { slot: "thread.panel", order: 5 },
      when: ({ thread }) => changesShown(thread, store().getState().allPlugins),
      render: ChangesPanel,
    });
    // The diff of one file, opened from either of them.
    ui.tabKind<DiffTabParams>({
      kind: DIFF_TAB,
      key: ({ path }) => path,
      title: ({ path }) => baseName(path),
      hint: ({ path }) => `Changes in ${path}`,
      icon: FileDiffIcon,
      render: DiffTab,
    });
    // Links in plugins' views to a file (and line) of a thread's changes.
    ui.changesOpener(openChangesAt);
  },
};

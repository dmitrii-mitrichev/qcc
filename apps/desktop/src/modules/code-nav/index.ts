// Finding one's way in code the window draws — a file in the viewer, a file's diff —
// by its text alone (no language server): a click on a word marks every place it
// stands in that file or that file's diff, and Shift+F12 (or the header's Usages
// button) lists where it stands in all the thread's files, in a tab. It works
// through `ui.sourceDecorator`, which later sources of marks (definitions from a
// parser) share.

import { SearchIcon } from "lucide-react";

import type { UiModule } from "../../ui/registry";
import { occurrencesSession } from "./occurrences";
import { USAGES_TAB, type UsagesTabParams, usagesSession } from "./usages";
import { UsagesTab, usagesTitle } from "./UsagesTab";

export const codeNavModule: UiModule = {
  id: "core.code-nav",
  activate(ui) {
    ui.sourceDecorator({ id: "code-nav.occurrences", order: 0, attach: occurrencesSession });
    // Before the occurrences: it sees Escape, which they take.
    ui.sourceDecorator({
      id: "code-nav.usages",
      order: -1,
      attach: (view) =>
        usagesSession(view, (threadId, params) => ui.openTab(threadId, { kind: USAGES_TAB, params })),
    });
    ui.tabKind<UsagesTabParams>({
      kind: USAGES_TAB,
      key: ({ word }) => word,
      title: usagesTitle,
      hint: ({ word }) => `Where “${word}” stands in the thread's files`,
      icon: SearchIcon,
      render: UsagesTab,
    });
  },
};

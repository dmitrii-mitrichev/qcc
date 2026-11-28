// Finding one's way in code the window draws — a file in the viewer, a file's diff —
// by its text alone (no language server): a click on a word marks every place it
// stands in that file or that file's diff. It works through `ui.sourceDecorator`,
// which later sources of marks (usages across the thread, definitions from a parser)
// share.

import type { UiModule } from "../../ui/registry";
import { occurrencesSession } from "./occurrences";

export const codeNavModule: UiModule = {
  id: "core.code-nav",
  activate(ui) {
    ui.sourceDecorator({ id: "code-nav.occurrences", order: 0, attach: occurrencesSession });
  },
};

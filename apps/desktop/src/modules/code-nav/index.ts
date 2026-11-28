// Finding one's way in a file the viewer shows as source, by its text alone (no
// language server): a click on a word marks every place it stands. It works through
// `ui.sourceDecorator`, which later sources of marks (usages across the thread,
// definitions from a parser) share.

import type { UiModule } from "../../ui/registry";
import { occurrencesSession } from "./occurrences";

export const codeNavModule: UiModule = {
  id: "core.code-nav",
  activate(ui) {
    ui.sourceDecorator({ id: "code-nav.occurrences", order: 0, attach: occurrencesSession });
  },
};

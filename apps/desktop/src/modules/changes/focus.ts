// Only this module reads the focus, so it lives here and not in the app's store; the rest
// of the window asks for it through `ui.changesOpener`.

import { useSyncExternalStore } from "react";

import type { ThreadId } from "../../api/protocol.gen";
import type { ChangesFocus } from "../../state/focus";
import { store } from "../../state/store";

let focus: ChangesFocus | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `line` is in the file as it is now. */
export function openChangesAt(threadId: ThreadId, path: string, line: number | null): void {
  const app = store();
  // On another thread the tab is only made the shown one, so going to the thread after
  // lands on Changes at that place.
  app.showTab(threadId, "changes");
  if (app.getState().selected !== threadId) app.select(threadId);
  focus = { threadId, path, line, seq: (focus?.seq ?? 0) + 1 };
  for (const listener of listeners) listener();
}

/** Only if the last request was for this thread. */
export function useChangesFocus(threadId: ThreadId): ChangesFocus | null {
  return useSyncExternalStore(subscribe, () => (focus?.threadId === threadId ? focus : null));
}

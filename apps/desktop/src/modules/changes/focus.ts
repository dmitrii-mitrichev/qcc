// The place in a thread's changes the Changes tab is asked to bring into view. Only
// this module reads it, so it lives here and not in the app's store; the rest of the
// window asks for it through `ui.changesOpener`.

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

/** Open a thread's changes at a file, and a line of it as it is now. */
export function openChangesAt(threadId: ThreadId, path: string, line: number | null): void {
  const app = store();
  // On the thread shown this is a place gone to; on another the tab is only made
  // the shown one, so going to the thread after is a single place, on Changes.
  app.showTab(threadId, "changes");
  if (app.getState().selected !== threadId) app.select(threadId);
  focus = { threadId, path, line, seq: (focus?.seq ?? 0) + 1 };
  for (const listener of listeners) listener();
}

/** The place last asked for in this thread's changes, if the last request was for it. */
export function useChangesFocus(threadId: ThreadId): ChangesFocus | null {
  return useSyncExternalStore(subscribe, () => (focus?.threadId === threadId ? focus : null));
}

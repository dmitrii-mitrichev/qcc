// Plugins report view changes (`ui.changed`); a view drawn with a different count asks the plugin
// again.

import type { UiChangedNotification } from "../api/protocol.gen";

export type UiChanges = Readonly<Record<string, number>>;

/** All copies of a view, or one thread's. */
export function uiChangeKey(plugin: string, view: string, threadId?: string | null): string {
  return threadId ? `${plugin}/${view}@${threadId}` : `${plugin}/${view}`;
}

export function noteUiChange(changes: UiChanges, change: Pick<UiChangedNotification, "plugin" | "view" | "thread_id">): UiChanges {
  const key = uiChangeKey(change.plugin, change.view, change.thread_id);
  return { ...changes, [key]: (changes[key] ?? 0) + 1 };
}

export function uiChangeCount(changes: UiChanges, plugin: string, view: string, threadId?: string | null): number {
  const all = changes[uiChangeKey(plugin, view)] ?? 0;
  return threadId ? all + (changes[uiChangeKey(plugin, view, threadId)] ?? 0) : all;
}

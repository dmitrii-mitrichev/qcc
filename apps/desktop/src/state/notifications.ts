import type { NotificationShowNotification, ThreadId } from "../api/protocol.gen";

export type Looking = {
  focused: boolean;
  selected: ThreadId | null;
};

/** One about the thread the user is looking at in a focused window is dropped if the plugin asks (`quiet_when_shown`). */
export function worthShowing(notification: NotificationShowNotification, looking: Looking): boolean {
  const thread = notification.thread_id ?? null;
  const onScreen = looking.focused && thread !== null && looking.selected === thread;
  return !(notification.quiet_when_shown === true && onScreen);
}

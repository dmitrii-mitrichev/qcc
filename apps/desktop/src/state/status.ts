import type { McpState, Thread } from "../api/protocol.gen";
import { type ChildState, childState, childStateLabel } from "./children";
import { type Seen, hasUnseenResult } from "./reads";
import type { Attention } from "./selectors";

/**
 * The few colors a status is drawn in, whatever it is the status of: running (the brand color),
 * ready or done (green), failed (red), waiting for the user (blue), and muted for what is idle,
 * off or archived. `ui/kit/StatusMark.tsx` draws them.
 */
export type StatusTone = "running" | "ready" | "failed" | "waiting" | "muted";

export const attentionTone: Record<Attention, StatusTone> = {
  active: "running",
  waiting: "waiting",
  failed: "failed",
  idle: "muted",
  archived: "muted",
};

export const childStateTone: Record<ChildState, StatusTone> = {
  working: "running",
  waiting: "waiting",
  failed: "failed",
  // Done is neutral: only a result the user has not looked at yet is green (`threadTone`).
  done: "muted",
  idle: "muted",
};

export const mcpStateTone: Record<McpState, StatusTone> = {
  starting: "running",
  ready: "ready",
  failed: "failed",
  "needs-auth": "waiting",
  disabled: "muted",
};

/**
 * A thread's own dot, the same wherever it is listed. A finished turn is green only until
 * the user opens the thread; then, like an idle or archived thread, it is muted.
 */
export function threadTone(thread: Thread, seen: Seen): StatusTone {
  if (thread.archived) return "muted";
  const state = childState(thread);
  return state === "done" && hasUnseenResult(thread, seen) ? "ready" : childStateTone[state];
}

export function threadToneLabel(thread: Thread, seen: Seen): string {
  if (thread.archived) return "Archived";
  const state = childState(thread);
  return state === "done" && hasUnseenResult(thread, seen) ? "Done, not opened yet" : childStateLabel[state];
}

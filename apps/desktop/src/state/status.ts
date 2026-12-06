import type { McpState, Thread } from "../api/protocol.gen";
import { type ChildState, childState, childStateLabel } from "./children";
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
  done: "ready",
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
 * A thread's own dot, the same wherever it is listed: a finished turn is done (green) in the
 * sidebar as on the Agents tab, and an archived thread is muted whatever it ended with.
 */
export function threadTone(thread: Thread): StatusTone {
  return thread.archived ? "muted" : childStateTone[childState(thread)];
}

export function threadToneLabel(thread: Thread): string {
  return thread.archived ? "Archived" : childStateLabel[childState(thread)];
}

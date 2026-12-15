import type { Thread } from "../api/protocol.gen";

export function waitsForReset(thread: Thread): boolean {
  return !thread.archived && Boolean(thread.pending_resume);
}

/** The local time of day, as `14:05`. */
export function clockText(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function resumeLine(thread: Thread): string {
  const pending = thread.pending_resume;
  if (!pending) return "";
  return `Waiting for the ${pending.window} limit to reset; continues at ${clockText(pending.at)}`;
}

/** What the thread does after a limit, given what the daemon's settings say. */
export function resumesAfterLimit(thread: Thread, setting: boolean | undefined): boolean {
  return thread.auto_resume ?? setting ?? false;
}

// A thread whose turn ended after the one the user last saw has news for them.

import type { Thread } from "../api/protocol.gen";

/** Thread id → `last_turn_at` of the turn last seen. */
export type Seen = Readonly<Record<string, number>>;

/** Threads started by other agents are left out: their answers go to the agent that started them. */
export function isUnread(thread: Thread, seen: Seen): boolean {
  if (thread.archived || thread.parent || thread.status === "active" || !thread.last_turn_at) return false;
  return thread.last_turn_at > (seen[thread.id] ?? 0);
}

/**
 * The last turn completed and the user has not opened the thread since: a result to look at.
 * Unlike `isUnread`, threads started by agents count too, since their results show on their
 * own rows and cards.
 */
export function hasUnseenResult(thread: Thread, seen: Seen): boolean {
  if (thread.archived || thread.status === "active" || thread.last_turn_status !== "completed" || !thread.last_turn_at) {
    return false;
  }
  return thread.last_turn_at > (seen[thread.id] ?? 0);
}

/** Unchanged when nothing is new. */
export function markSeen(seen: Seen, thread: Thread): Seen {
  const at = thread.last_turn_at ?? 0;
  return (seen[thread.id] ?? 0) >= at ? seen : { ...seen, [thread.id]: at };
}

export function markUnseen(seen: Seen, thread: Thread): Seen {
  const at = thread.last_turn_at ?? 0;
  return at === 0 ? seen : { ...seen, [thread.id]: at - 1 };
}

/** On first run, what is already there counts as seen rather than as news. */
export function seenEverything(threads: readonly Thread[]): Seen {
  return Object.fromEntries(threads.map((thread) => [thread.id, thread.last_turn_at ?? 0]));
}

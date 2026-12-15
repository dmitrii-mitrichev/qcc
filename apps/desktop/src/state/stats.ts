// Folded from the same events as the timeline and kept beside it, so a panel never
// re-reads the journal.

import type {
  Compaction,
  ContextUsage,
  ThreadEvent,
  TokenUsage,
  TurnId,
  TurnStatus,
  UsageSnapshot,
} from "../api/protocol.gen";
import type { Entry } from "./timeline";

export type TurnRecord = { id: TurnId; startedAt: number; endedAt?: number; status?: TurnStatus };

export type UsagePoint = { ts: number; usage: UsageSnapshot };

export type ThreadStats = {
  turns: readonly TurnRecord[];
  usage: readonly UsagePoint[];
  compactions: readonly { ts: number; compaction: Compaction }[];
  /** A provider counts its total per session, so the thread's total is these plus `current`. */
  banked: TokenUsage;
  current: TokenUsage;
  context?: ContextUsage;
  /** When the breakdown came, to tell whether usage reported since has moved past it. */
  contextAt?: number;
};

const zero: TokenUsage = { input_tokens: 0, output_tokens: 0, cached_input_tokens: null };

export const emptyStats: ThreadStats = { turns: [], usage: [], compactions: [], banked: zero, current: zero };

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const cached = a.cached_input_tokens == null && b.cached_input_tokens == null
    ? null
    : (a.cached_input_tokens ?? 0) + (b.cached_input_tokens ?? 0);
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cached_input_tokens: cached,
  };
}

function restarted(previous: TokenUsage, next: TokenUsage): boolean {
  return (
    next.input_tokens < previous.input_tokens ||
    next.output_tokens < previous.output_tokens ||
    (next.cached_input_tokens ?? 0) < (previous.cached_input_tokens ?? 0)
  );
}

/**
 * Reports without `context_used` (from older bridges) are read as the last request's
 * fresh plus cached input.
 */
export function contextUsed(usage: UsageSnapshot): number {
  return usage.context_used ?? usage.last.input_tokens + (usage.last.cached_input_tokens ?? 0);
}

/** The timeline decides which events are new, so this does not. */
export function applyStats(stats: ThreadStats, event: ThreadEvent): ThreadStats {
  switch (event.type) {
    case "turn/started":
      return { ...stats, turns: [...stats.turns, { id: event.turn_id, startedAt: event.ts }] };
    case "turn/completed": {
      const index = stats.turns.findLastIndex((turn) => turn.id === event.turn_id);
      if (index < 0) return stats;
      const turns = stats.turns.slice();
      turns[index] = { ...turns[index]!, endedAt: event.ts, status: event.status };
      return { ...stats, turns };
    }
    case "usage/updated": {
      const { total } = event.usage;
      // A session that ended without a word and a new one that counts from zero
      // look the same as a count going down; providers that carry their count over
      // a resume never go down, so nothing is counted twice.
      const banked = restarted(stats.current, total) ? addUsage(stats.banked, stats.current) : stats.banked;
      return { ...stats, banked, current: total, usage: [...stats.usage, { ts: event.ts, usage: event.usage }] };
    }
    case "context/usage":
      return { ...stats, context: event.context, contextAt: event.ts };
    case "session/compacted":
      return { ...stats, compactions: [...stats.compactions, { ts: event.ts, compaction: event.compaction }] };
    case "thread/reset":
      return {
        ...stats,
        usage: [],
        compactions: [],
        context: undefined,
        contextAt: undefined,
        banked: addUsage(stats.banked, stats.current),
        current: zero,
      };
    default:
      return stats;
  }
}

export function threadTotal(stats: ThreadStats): TokenUsage {
  return addUsage(stats.banked, stats.current);
}

export type TurnSummary = {
  count: number;
  completed: number;
  failed: number;
  interrupted: number;
  /** Milliseconds, turns that ended only. */
  working: number;
  longest: number;
  running: number | null;
};

export function turnSummary(turns: readonly TurnRecord[]): TurnSummary {
  const summary: TurnSummary = {
    count: turns.length,
    completed: 0,
    failed: 0,
    interrupted: 0,
    working: 0,
    longest: 0,
    running: null,
  };
  for (const turn of turns) {
    if (turn.endedAt === undefined) continue;
    const took = Math.max(0, turn.endedAt - turn.startedAt);
    summary.working += took;
    summary.longest = Math.max(summary.longest, took);
    if (turn.status) summary[turn.status] += 1;
  }
  // Only the last turn can still be running; an earlier one without an end was
  // cut off by a session that went away.
  const last = turns.at(-1);
  if (last && last.endedAt === undefined) summary.running = last.startedAt;
  return summary;
}

export type Activity = {
  commands: number;
  failedCommands: number;
  questions: number;
  unanswered: number;
  errors: number;
};

export function activityOf(entries: readonly Entry[]): Activity {
  const activity: Activity = { commands: 0, failedCommands: 0, questions: 0, unanswered: 0, errors: 0 };
  for (const entry of entries) {
    if (entry.kind === "interaction") {
      activity.questions += 1;
      if (!entry.resolution || entry.resolution.type === "cancelled") activity.unanswered += 1;
    } else if (entry.kind === "notice") {
      if (entry.level === "error") activity.errors += 1;
    } else if (entry.kind === "item" && entry.item.type === "command") {
      const item = entry.item;
      activity.commands += 1;
      if (item.status === "failed" || (item.exit_code != null && item.exit_code !== 0)) activity.failedCommands += 1;
    }
  }
  return activity;
}

/**
 * A view of the working tree reloads when this grows, rather than on every event or only
 * at the end of a turn.
 */
export function settledEdits(entries: readonly Entry[]): number {
  let count = 0;
  for (const entry of entries) {
    // A rewind with the files rewrote them, and so did undoing it.
    if (entry.kind === "rewind" && entry.files) count += entry.undone ? 2 : 1;
    if (entry.kind !== "item" || entry.item.status === "pending") continue;
    if (entry.item.type === "fileChange" || entry.item.type === "command") count += 1;
  }
  return count;
}

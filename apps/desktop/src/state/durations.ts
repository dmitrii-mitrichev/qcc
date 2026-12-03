import { elapsed } from "../util/format";
import type { Turns } from "./fork";
import type { TurnRecord } from "./stats";

export type Timing = { startedAt: number; endedAt?: number };

/**
 * Imported or forked history, and providers that report an item's start and end at once,
 * give misleading zero durations.
 */
export const SETTLED_MIN_MS = 2000;

export const RUNNING_MIN_MS = 5000;

export function durationLabel(timing: Timing | undefined, running: boolean, now: number): string | null {
  if (!timing) return null;
  if (running) {
    const took = now - timing.startedAt;
    return took >= RUNNING_MIN_MS ? elapsed(took) : null;
  }
  if (timing.endedAt === undefined) return null;
  const took = timing.endedAt - timing.startedAt;
  return took >= SETTLED_MIN_MS ? elapsed(took) : null;
}

/** Lets a running row wait without a ticking clock until it is worth labelling. */
export function untilShown(timing: Timing, now: number): number {
  return Math.max(0, timing.startedAt + RUNNING_MIN_MS - now);
}

export function timingHint(timing: Timing): string {
  const at = (ts: number) =>
    new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const day = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const started = `Started ${day(timing.startedAt)} ${at(timing.startedAt)}`;
  if (timing.endedAt === undefined) return started;
  const sameDay = day(timing.startedAt) === day(timing.endedAt);
  return `${started}, ended ${sameDay ? "" : `${day(timing.endedAt)} `}${at(timing.endedAt)}`;
}

/**
 * Keyed by the turn's last reply, under which its time is shown; measured from the turn's
 * own events, so it counts the whole turn, not just the reply.
 */
export function turnTimings(turns: Turns, records: readonly TurnRecord[]): ReadonlyMap<string, Timing> {
  const timings = new Map<string, Timing>();
  for (const turn of turns.ended) {
    if (!turn.replyItem) continue;
    const record = records.findLast((record) => record.id === turn.turnId && record.endedAt !== undefined);
    if (!record) continue;
    timings.set(turn.replyItem, { startedAt: record.startedAt, endedAt: record.endedAt });
  }
  return timings;
}

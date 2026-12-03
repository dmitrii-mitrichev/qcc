// What a thread's agent waits on in the background: commands and sub-agents it left
// running, monitors, timers it set to wake itself, prompts it scheduled. While one
// is pending an idle agent may still come back on its own. Drawn by the `waits`
// module.

import type { AgentWait, Thread, WaitKind } from "../api/protocol.gen";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** What the thread's agent waits on; empty when nothing, or its agent does not say. */
export function waitsOf(thread: Thread): readonly AgentWait[] {
  return thread.waits ?? [];
}

export function showsWaits(thread: Thread): boolean {
  return waitsOf(thread).length > 0;
}

/** The kind of a wait, as a noun. */
export function kindName(kind: WaitKind): string {
  switch (kind) {
    case "command":
      return "Command";
    case "monitor":
      return "Monitor";
    case "agent":
      return "Sub-agent";
    case "timer":
      return "Timer";
    case "schedule":
      return "Scheduled prompt";
    case "other":
      return "Background task";
  }
}

/** A time to go, short: `42s`, `4m`, `1h 5m`, `2d 3h`. */
export function countdown(ms: number): string {
  const left = Math.max(0, ms);
  if (left < MINUTE) return `${Math.ceil(left / SECOND)}s`;
  if (left < HOUR) return `${Math.floor(left / MINUTE)}m`;
  if (left < 24 * HOUR) {
    const minutes = Math.floor((left % HOUR) / MINUTE);
    return minutes ? `${Math.floor(left / HOUR)}h ${minutes}m` : `${Math.floor(left / HOUR)}h`;
  }
  return `${Math.floor(left / (24 * HOUR))}d ${Math.floor((left % (24 * HOUR)) / HOUR)}h`;
}

/** Whether the wait has a time still ahead. */
function ahead(wait: AgentWait, now: number): wait is AgentWait & { at: number } {
  return wait.at != null && wait.at > now;
}

/**
 * When the wait fires, in words: `fires in 4m` for a timer or a scheduled prompt,
 * `gives up in 4m` for a monitor, `due` once the time has passed and the agent has
 * not said yet; with how often for a recurring one. Empty for a wait with no set time.
 */
export function whenText(wait: AgentWait, now: number): string {
  const parts: string[] = [];
  if (wait.every) parts.push(wait.every.toLowerCase());
  if (ahead(wait, now)) {
    const verb = wait.kind === "monitor" ? "gives up" : wait.every ? "next" : "fires";
    parts.push(`${verb} in ${countdown(wait.at - now)}`);
  } else if (wait.at != null && wait.kind !== "monitor" && !wait.every) {
    parts.push("due");
  }
  return parts.join(", ");
}

/** The wait that comes first: the soonest of those with a time ahead, else the first. */
export function nextWait(waits: readonly AgentWait[], now: number): AgentWait | null {
  let next: AgentWait | null = null;
  for (const wait of waits) {
    if (!ahead(wait, now)) continue;
    if (next === null || wait.at < (next.at ?? Infinity)) next = wait;
  }
  return next ?? waits[0] ?? null;
}

/** One line for all of them: the one that comes first, and how many more. */
export function waitsLine(waits: readonly AgentWait[], now: number): string {
  const next = nextWait(waits, now);
  if (next === null) return "Nothing";
  const when = whenText(next, now);
  const first = `${kindName(next.kind)}${when ? `, ${when}` : ""}`;
  return waits.length > 1 ? `${first} (+${waits.length - 1} more)` : first;
}

/** The short face of the waits where room is tight: a countdown, or how many. */
export function waitsBadgeText(waits: readonly AgentWait[], now: number): string {
  const next = nextWait(waits, now);
  if (next && ahead(next, now)) return countdown(next.at - now);
  return String(waits.length);
}

/** How often the clock has to tick to keep the countdowns true; null: never. */
export function tickMs(waits: readonly AgentWait[], now: number): number | null {
  const left = waits.filter((wait) => ahead(wait, now)).map((wait) => (wait.at ?? 0) - now);
  if (left.length === 0) return null;
  return Math.min(...left) < 2 * MINUTE ? SECOND : 15 * SECOND;
}

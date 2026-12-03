import {
  AlarmClockIcon,
  BotIcon,
  CalendarClockIcon,
  CogIcon,
  HourglassIcon,
  RadarIcon,
  TerminalIcon,
} from "lucide-react";

import type { AgentWait, Thread, WaitKind } from "../../api/protocol.gen";
import { kindName, tickMs, waitsBadgeText, waitsLine, waitsOf, whenText } from "../../state/waits";
import type { ThreadContext } from "../../ui/registry";
import { useNow } from "../../util/useNow";

const ICONS: Record<WaitKind, typeof HourglassIcon> = {
  command: TerminalIcon,
  monitor: RadarIcon,
  agent: BotIcon,
  timer: AlarmClockIcon,
  schedule: CalendarClockIcon,
  other: CogIcon,
};

/** The time, ticking as often as the soonest countdown of the waits needs. */
function useWaitClock(waits: readonly AgentWait[]): number {
  return useNow(tickMs(waits, Date.now()));
}

function WaitRow({ wait, now }: { wait: AgentWait; now: number }) {
  const Icon = ICONS[wait.kind];
  const when = whenText(wait, now);
  return (
    <li className="flex min-w-0 items-center gap-2 px-1.5 py-0.5 text-sm">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="shrink-0 text-muted-foreground">{kindName(wait.kind)}</span>
      <span className="min-w-0 truncate" title={wait.label}>
        {wait.label}
      </span>
      {when && <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{when}</span>}
    </li>
  );
}

/**
 * What the agent waits on, over the composer: an idle thread with something here is
 * not done, its agent comes back when one of them fires.
 */
export function WaitsPanel({ thread }: ThreadContext) {
  const waits = waitsOf(thread);
  const now = useWaitClock(waits);
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex min-w-0 items-center gap-2 px-3 pt-1.5 text-sm">
        <HourglassIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-medium">Waiting on</span>
        <span className="min-w-0 truncate text-muted-foreground">
          {thread.status === "active" ? "in the background" : "the agent comes back on its own"}
        </span>
      </div>
      <ul className="flex max-h-40 flex-col overflow-y-auto px-1.5 pb-1.5 pt-0.5">
        {waits.map((wait) => (
          <WaitRow key={`${wait.kind}:${wait.id}`} wait={wait} now={now} />
        ))}
      </ul>
    </div>
  );
}

/** The waits' face as a chip beside the composer, if the user moves them there. */
export function WaitsSummary({ thread }: ThreadContext) {
  const waits = waitsOf(thread);
  const now = useWaitClock(waits);
  return (
    <>
      <HourglassIcon /> {waitsBadgeText(waits, now)}
    </>
  );
}

/** That the agent waits on something, and how soon it fires, where the thread is listed. */
export function WaitsBadge({ thread }: { thread: Thread }) {
  const waits = waitsOf(thread);
  const now = useWaitClock(waits);
  const lines = waits.map((wait) => {
    const when = whenText(wait, now);
    return `${kindName(wait.kind)}: ${wait.label}${when ? ` (${when})` : ""}`;
  });
  return (
    <span
      className="inline-flex items-center gap-0.5 text-xs tabular-nums text-muted-foreground"
      title={`Waiting on ${waitsLine(waits, now)}\n${lines.join("\n")}`}
    >
      <HourglassIcon className="size-3" />
      {waitsBadgeText(waits, now)}
    </span>
  );
}

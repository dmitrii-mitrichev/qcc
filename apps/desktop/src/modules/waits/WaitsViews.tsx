import { HourglassIcon } from "lucide-react";

import type { AgentWait, Thread } from "../../api/protocol.gen";
import { kindName, tickMs, waitsBadgeText, waitsLine, waitsOf, whenText } from "../../state/waits";
import { useNow } from "../../util/useNow";

function useWaitClock(waits: readonly AgentWait[]): number {
  return useNow(tickMs(waits, Date.now()));
}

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

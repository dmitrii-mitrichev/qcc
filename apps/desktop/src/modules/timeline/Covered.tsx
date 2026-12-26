import { MessageSquareIcon } from "lucide-react";
import { useMemo } from "react";

import { store } from "../../state/store";
import type { Timeline } from "../../state/timeline";
import type { ThreadContext } from "../../ui/registry";
import { Composer } from "./Composer";
import { Button } from "@/components/ui/button";

/** Long enough for any window's one line. */
const SHOWN = 400;

/** The end of what the agent said last, its latest paragraph, on one line. */
function lastReply(timeline: Timeline): string | null {
  for (let index = timeline.entries.length - 1; index >= 0; index--) {
    const entry = timeline.entries[index]!;
    if (entry.kind !== "item" || entry.item.type !== "agentMessage") continue;
    const paragraph = entry.item.text.trim().split(/\n\s*\n/).at(-1)!;
    const line = paragraph.replace(/\s+/g, " ").trim();
    if (line !== "") return line.slice(0, SHOWN);
  }
  return null;
}

/** What stays of the timeline under a block that fills the thread's view: the last reply and the message box. */
export function CoveredTimeline(context: ThreadContext) {
  const { thread, timeline, provider } = context;
  const reply = useMemo(() => (timeline ? lastReply(timeline) : null), [timeline]);
  if (!timeline) return null;
  return (
    <>
      <div className="flex flex-none items-center gap-2 border-t bg-muted px-gutter py-1.5 text-sm text-muted-foreground">
        <MessageSquareIcon className="size-3.5 flex-none" />
        <p className="min-w-0 flex-1 truncate">
          <span className="text-foreground">{provider?.name ?? thread.provider}</span>
          {reply && <> · {reply}</>}
        </p>
        <Button variant="outline" size="sm" className="flex-none" onClick={() => store().expandBlock(thread.id, null)}>
          Show chat
        </Button>
      </div>
      <Composer thread={thread} timeline={timeline} provider={provider} context={context} />
    </>
  );
}

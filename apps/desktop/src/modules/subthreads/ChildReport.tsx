import { BellIcon, MessageSquareTextIcon } from "lucide-react";

import type { Thread, ThreadId } from "../../api/protocol.gen";
import { useApp } from "../../state/store";
import { isSettled, subthreadState } from "../../state/subthreads";
import { ItemTrace } from "../../ui/kit";
import { plural } from "../../util/format";
import { useNow } from "../../util/useNow";
import { SubthreadRow } from "./SubthreadsTrace";

/**
 * The message qcc sent an agent when threads it started finished, drawn as what it is: a
 * card from qcc with a row per thread that opens it, and the text the agent got folded
 * under it. Not the user's words, so it stands apart from their messages.
 */
export function ChildReport(props: { threads: readonly ThreadId[]; text: string }) {
  const known = useApp((state) => state.threads);
  const threads = props.threads.map((id) => known[id]).filter((thread): thread is Thread => !!thread);
  const running = threads.some((thread) => !isSettled(subthreadState(thread)));
  const now = useNow(running ? 1000 : null);
  const count = plural(props.threads.length, "subthread");
  return (
    <div className="overflow-hidden rounded-lg border bg-card" data-slot="child-report">
      <div className="flex min-w-0 items-center gap-3 p-3">
        <span className="flex size-8 flex-none items-center justify-center rounded-md bg-foreground/5">
          <BellIcon aria-hidden className="size-[18px] text-muted-foreground" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">
            {props.threads.length === 1 ? "A subthread finished" : `${count} finished`}
          </span>
          <span className="truncate text-meta text-muted-foreground">
            Sent to the agent by qcc, not by you
          </span>
        </span>
      </div>
      {threads.length > 0 && (
        <ul className="flex flex-col gap-0.5 border-t px-1 py-1">
          {threads.map((thread) => (
            <li key={thread.id}>
              <SubthreadRow thread={thread} now={now} compact />
            </li>
          ))}
        </ul>
      )}
      <div className="border-t px-3 py-1">
        <ItemTrace icon={<MessageSquareTextIcon />} title="What the agent was told" status="completed">
          <p className="text-meta whitespace-pre-wrap text-muted-foreground">{props.text}</p>
        </ItemTrace>
      </div>
    </div>
  );
}

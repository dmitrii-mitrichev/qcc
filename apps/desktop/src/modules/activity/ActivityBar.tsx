import {
  AlarmClockIcon,
  BotIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleStopIcon,
  CogIcon,
  GitBranchIcon,
  GitForkIcon,
  HourglassIcon,
  LayersIcon,
  RadarIcon,
  ShieldIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";

import type { AgentWait, Thread, WaitKind } from "../../api/protocol.gen";
import { useApp } from "../../state/store";
import {
  type Activity,
  type ActivityInput,
  activityThreads,
  activityTiming,
  activityTitle,
  activityTone,
  backgroundActivities,
  isDismissible,
  summarize,
} from "../../state/subthreads";
import { kindName, whenText } from "../../state/waits";
import type { ThreadContext } from "../../ui/registry";
import { elapsed } from "../../util/format";
import { useNow } from "../../util/useNow";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { revealEntry } from "../timeline/threadNotes";
import { Segments, toneText } from "../subthreads/Progress";
import { SubthreadRow } from "../subthreads/SubthreadsTrace";

// Failures the user put away, per thread, while the window lives: a failure stays until
// then, and coming back to the thread should not bring it back.
const dismissedByThread = new Map<string, Set<string>>();

function useDismissed(threadId: string): [ReadonlySet<string>, (key: string) => void] {
  const [, redraw] = useState(0);
  const dismissed = dismissedByThread.get(threadId) ?? EMPTY;
  const dismiss = useCallback(
    (key: string) => {
      const next = new Set(dismissedByThread.get(threadId) ?? []);
      next.add(key);
      dismissedByThread.set(threadId, next);
      redraw((count) => count + 1);
    },
    [threadId],
  );
  return [dismissed, dismiss];
}

const EMPTY: ReadonlySet<string> = new Set();

/** For the block's `when`, outside React: the same rules the bar draws by. */
export function activitiesNow(context: ThreadContext, threads: ActivityInput["threads"]): Activity[] {
  if (!context.timeline || context.thread.archived) return [];
  return backgroundActivities({
    thread: context.thread,
    entries: context.timeline.entries,
    threads,
    now: Date.now(),
    dismissed: dismissedByThread.get(context.thread.id),
  });
}

function useActivities(context: ThreadContext): { activities: Activity[]; now: number; dismiss: (key: string) => void } {
  const threads = useApp((state) => state.threads);
  const [dismissed, dismiss] = useDismissed(context.thread.id);
  // Every second: the clocks, and a completed wait that goes after a few seconds.
  const now = useNow(1000);
  const entries = context.timeline?.entries;
  const activities = useMemo(
    () =>
      entries && !context.thread.archived
        ? backgroundActivities({ thread: context.thread, entries, threads, now, dismissed })
        : [],
    [context.thread, entries, threads, now, dismissed],
  );
  return { activities, now, dismiss };
}

const WAIT_ICONS: Record<WaitKind, typeof HourglassIcon> = {
  command: TerminalIcon,
  monitor: RadarIcon,
  agent: BotIcon,
  timer: AlarmClockIcon,
  schedule: CalendarClockIcon,
  other: CogIcon,
};

function ActivityIcon({ activity, className }: { activity: Activity; className?: string }) {
  const tone = activityTone(activity);
  const color = toneText[tone];
  const props = { "aria-hidden": true, className: cn("size-4 shrink-0", color, className) };
  if (tone === "failed") return <CircleAlertIcon {...props} />;
  switch (activity.kind) {
    case "spawn":
      return <GitForkIcon {...props} />;
    case "wait":
      if (tone === "attention") return <CircleAlertIcon {...props} />;
      if (tone === "done") return <CircleCheckIcon {...props} />;
      if (tone === "muted") return <CircleStopIcon {...props} />;
      return <HourglassIcon {...props} />;
    case "attention":
      return <CircleAlertIcon {...props} />;
    case "environment":
      return <GitBranchIcon {...props} />;
    case "interaction":
      return <ShieldIcon {...props} />;
    case "background": {
      if (activity.waits.length > 1) return <LayersIcon {...props} />;
      const Icon = WAIT_ICONS[activity.waits[0]!.wait.kind];
      return <Icon {...props} />;
    }
  }
}

/** What stands on the right of the bar: progress for threads, else a time or a word. */
function ActivityMeta({ activity, now }: { activity: Activity; now: number }) {
  const threads = activityThreads(activity);
  const timing = activityTiming(activity);
  const time = timing ? elapsed((timing.endedAt ?? now) - timing.startedAt) : null;
  let progress: ReactNode = null;
  if (activity.kind === "spawn" || activity.kind === "wait") {
    const summary = summarize(threads, activity.kind === "spawn" ? activity.pending : activity.unknown);
    progress = (
      <>
        <Segments segments={summary.segments} />
        {activity.kind === "wait" && (
          <span className="tabular-nums">
            {summary.finished}/{summary.total}
          </span>
        )}
      </>
    );
  }
  const word =
    activity.kind === "interaction"
      ? activity.approvals > 0
        ? "Review"
        : "Answer"
      : activity.kind === "background" && activity.waits.length > 1
        ? `${activity.waits.length} running`
        : activity.kind === "environment" && activity.state === "failed"
          ? "Details"
          : null;
  const tail = time ?? word;
  return (
    <span className="flex shrink-0 items-center gap-2 text-meta text-muted-foreground">
      {progress}
      {progress && tail && <span aria-hidden className="h-3.5 w-px bg-border" />}
      {tail && <span className="tabular-nums">{tail}</span>}
    </span>
  );
}

function WaitRow({ wait, command, entryKey, threadId, now }: { wait: AgentWait; command?: string; entryKey?: string; threadId: string; now: number }) {
  const Icon = WAIT_ICONS[wait.kind];
  const when = whenText(wait, now);
  const content = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">{kindName(wait.kind)}</span>
      <span className="min-w-0 truncate" title={command ?? wait.label}>
        {wait.label || command}
      </span>
      {when && <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{when}</span>}
    </>
  );
  // Only what the timeline has an entry for leads there.
  if (!entryKey) return <li className="flex min-w-0 items-center gap-2 px-2 py-1">{content}</li>;
  return (
    <li>
      <button
        data-slot="activity-action"
        type="button"
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted"
        onClick={() => revealEntry(threadId, entryKey, { open: true })}
        title="Show in the timeline"
      >
        {content}
      </button>
    </li>
  );
}

function ActivityDetails({ activity, thread, now }: { activity: Activity; thread: Thread; now: number }) {
  switch (activity.kind) {
    case "spawn":
    case "wait":
    case "attention": {
      const threads = activityThreads(activity);
      const unseen = activity.kind === "spawn" ? activity.pending : activity.kind === "wait" ? activity.unknown : 0;
      return (
        <ul className="flex flex-col">
          {threads.map((child) => (
            <li key={child.id}>
              <SubthreadRow thread={child} now={now} compact />
            </li>
          ))}
          {unseen > 0 && (
            <li className="px-2 py-1 text-muted-foreground">
              {activity.kind === "spawn" ? `${unseen} still being created…` : `${unseen} not listed here`}
            </li>
          )}
        </ul>
      );
    }
    case "background":
      return (
        <ul className="flex flex-col">
          {activity.waits.map(({ wait, command, entryKey }) => (
            <WaitRow key={`${wait.kind}:${wait.id}`} wait={wait} command={command} entryKey={entryKey} threadId={thread.id} now={now} />
          ))}
        </ul>
      );
    case "environment":
      return (
        <p className="px-2 py-1 text-muted-foreground">
          {activity.state === "failed"
            ? "The thread's worktree could not be prepared; the next message tries again."
            : `Making a worktree for this thread from ${thread.environment?.source_dir ?? "its folder"}.`}
        </p>
      );
    case "interaction":
      return (
        <ul className="flex flex-col">
          {(thread.pending_interactions ?? []).map((pending) => (
            <li key={pending.id} className="truncate px-2 py-1">
              {pending.request.type === "approval" ? pending.request.title : "A question for you, in the timeline"}
            </li>
          ))}
        </ul>
      );
  }
}

/**
 * A line over the composer for what goes on in the background — threads being started or
 * waited on, a worktree being made, the agent's own background tasks — that unfolds into
 * the details. The most pressing activity leads; the others are counted and listed unfolded.
 */
export function ActivityBar(context: ThreadContext) {
  const { activities, now, dismiss } = useActivities(context);
  const [open, setOpen] = useState(false);
  const lead = activities[0];
  if (!lead) return null;
  const more = activities.length - 1;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border bg-card text-[13px]">
      <div className="flex h-[38px] min-w-0 items-center gap-1 pr-1.5">
        <CollapsibleTrigger
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg pl-3 pr-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          aria-label={`${activityTitle(lead)}: ${open ? "hide" : "show"} details`}
        >
          <ActivityIcon activity={lead} />
          <span className="min-w-0 flex-1 truncate text-foreground" title={activityTitle(lead)}>
            {activityTitle(lead)}
          </span>
          {more > 0 && <span className="shrink-0 text-meta text-muted-foreground">+{more}</span>}
          <ActivityMeta activity={lead} now={now} />
          <ChevronDownIcon
            aria-hidden
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-(--motion-fast)", open && "rotate-180")}
          />
        </CollapsibleTrigger>
        {isDismissible(lead) && (
          <button
            data-slot="activity-action"
            type="button"
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => dismiss(lead.key)}
            title="Dismiss"
            aria-label="Dismiss"
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </div>
      <CollapsibleContent>
        <div className="flex max-h-64 flex-col gap-2 overflow-y-auto border-t p-1.5">
          {activities.map((activity) => (
            <section key={activity.key} className="flex min-w-0 flex-col">
              {activities.length > 1 && (
                <h4 className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-meta font-medium text-muted-foreground">
                  <ActivityIcon activity={activity} className="size-3.5" />
                  <span className="truncate">{activityTitle(activity)}</span>
                  {isDismissible(activity) && activity !== lead && (
                    <button type="button" data-slot="activity-action" className="ml-auto hover:text-foreground" onClick={() => dismiss(activity.key)}>
                      Dismiss
                    </button>
                  )}
                </h4>
              )}
              <ActivityDetails activity={activity} thread={context.thread} now={now} />
            </section>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Moved beside the composer as a chip: the lead activity, short. */
export function ActivitySummary(context: ThreadContext) {
  const { activities } = useActivities(context);
  const lead = activities[0];
  if (!lead) return null;
  return (
    <>
      <ActivityIcon activity={lead} /> {activityTitle(lead)}
    </>
  );
}

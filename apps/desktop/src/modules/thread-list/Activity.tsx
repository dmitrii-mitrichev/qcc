import { ChevronRightIcon, MessageCircleIcon } from "lucide-react";
import { useMemo } from "react";

import type { Thread } from "../../api/protocol.gen";
import { useMediaQuery } from "../../hooks/use-media-query";
import { NARROW } from "../../state/layout";
import { rowStatus, threadProject, threadTitle } from "../../state/selectors";
import { threadTone, threadToneLabel } from "../../state/status";
import { store, useApp } from "../../state/store";
import { activityMark, activityOf, activityText } from "../../state/threadList";
import { CountBadge } from "../../ui/badges";
import { ui } from "../../ui/registry";
import { StatusDot } from "../../ui/kit/StatusMark";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

function useActivity() {
  const threads = useApp((state) => state.threads);
  return useMemo(() => activityOf(Object.values(threads)), [threads]);
}

function openActivity() {
  ui.showDialog(({ close }) => <ActivitySheet close={close} />);
}

/** The counts as two dots, each with its number: waiting blue, running in the brand color. */
function Counts({ running, waiting }: { running: number; waiting: number }) {
  return (
    <span className="flex min-w-0 items-center gap-2 tabular-nums">
      {waiting > 0 && (
        <span className="flex items-center gap-1.5 font-medium text-info">
          <StatusDot tone="waiting" />
          {waiting} waiting
        </span>
      )}
      {running > 0 && (
        <span className="flex items-center gap-1.5">
          <StatusDot tone="running" />
          {running} running
        </span>
      )}
    </span>
  );
}

/** The sidebar's foot on a wide screen. */
export function ActivityFoot() {
  const { running, waiting } = useActivity();
  const narrow = useMediaQuery(NARROW);
  if (narrow || running.length + waiting.length === 0) return null;
  return (
    <button
      type="button"
      className="flex w-full items-center gap-item rounded-none border-0 border-t border-border bg-transparent px-3 py-1.5 text-left text-meta text-muted-foreground transition-colors duration-(--motion-fast) hover:bg-card hover:text-foreground"
      title="Every running agent and every one waiting for you, in any project"
      aria-label={activityText({ running: running.length, waiting: waiting.length })}
      onClick={openActivity}
    >
      <Counts running={running.length} waiting={waiting.length} />
      <ChevronRightIcon aria-hidden className="ml-auto size-3.5 flex-none text-faint" />
    </button>
  );
}

/** The collapsed sidebar's button. It keeps its place with nothing to count, so no icon jumps. */
export function ActivityRail() {
  const { running, waiting } = useActivity();
  const counts = { running: running.length, waiting: waiting.length };
  const mark = activityMark(counts);
  const label = mark ? activityText(counts) : "No agent is running or waiting";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="relative text-muted-foreground hover:bg-card hover:text-foreground"
            aria-label={label}
            disabled={!mark}
            onClick={openActivity}
          />
        }
      >
        <MessageCircleIcon />
        {mark?.kind === "waiting" && <CountBadge count={mark.count} attention />}
        {mark?.kind === "running" && (
          <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-secondary" />
        )}
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** On a phone, above every screen. */
export function ActivityStrip() {
  const { running, waiting } = useActivity();
  const narrow = useMediaQuery(NARROW);
  if (!narrow || running.length + waiting.length === 0) return null;
  return (
    <button
      type="button"
      className={cn(
        "flex min-h-touch w-full flex-none items-center gap-item rounded-none border-0 border-b border-border px-gutter text-left text-meta",
        waiting.length > 0 ? "bg-info/10" : "bg-secondary",
      )}
      aria-label={`${activityText({ running: running.length, waiting: waiting.length })}: show them`}
      onClick={openActivity}
    >
      <Counts running={running.length} waiting={waiting.length} />
      <ChevronRightIcon aria-hidden className="ml-auto size-4 flex-none text-faint" />
    </button>
  );
}

function ActivitySheet({ close }: { close: () => void }) {
  const { running, waiting } = useActivity();
  const go = (thread: Thread) => {
    close();
    store().select(thread.id);
  };
  const empty = running.length + waiting.length === 0;
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Agents at work</SheetTitle>
          <SheetDescription>
            {empty ? "No agent is running or waiting now." : activityText({ running: running.length, waiting: waiting.length })}, in
            every project.
          </SheetDescription>
        </SheetHeader>
        {waiting.length > 0 && <Section title="Waiting for you" threads={waiting} go={go} />}
        {running.length > 0 && <Section title="Running" threads={running} go={go} />}
      </SheetContent>
    </Sheet>
  );
}

function Section({ title, threads, go }: { title: string; threads: readonly Thread[]; go: (thread: Thread) => void }) {
  const seen = useApp((state) => state.seen);
  return (
    <section className="flex flex-col gap-1" aria-label={title}>
      <h3 className="text-meta font-medium text-muted-foreground">{title}</h3>
      <ul className="-mx-2 flex flex-col">
        {threads.map((thread) => {
          const status = rowStatus(thread, false);
          return (
            <li key={thread.id}>
              <button
                type="button"
                className="flex w-full items-start gap-item rounded-control border-0 bg-transparent px-2 py-1.5 text-left hover:bg-card narrow:min-h-touch focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                onClick={() => go(thread)}
              >
                <StatusDot tone={threadTone(thread, seen)} title={threadToneLabel(thread, seen)} className="mt-1.5" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="line-clamp-2 text-sm break-words">{threadTitle(thread)}</span>
                  <span className="truncate text-meta text-muted-foreground">
                    {threadProject(thread).name}
                    {status && ` · ${status.text}`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

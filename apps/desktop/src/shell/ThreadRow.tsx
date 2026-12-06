import { ChevronDownIcon, ChevronRightIcon, GitBranchIcon, GitForkIcon, PinIcon } from "lucide-react";
import type { PointerEvent } from "react";

import type { Thread } from "../api/protocol.gen";
import { isUnread } from "../state/reads";
import {
  agentMark,
  attentionLabel,
  rowStatus,
  threadProject,
  threadTitle,
  type AgentMark as Mark,
  type RowStatus,
  type TreeRow,
} from "../state/selectors";
import { attentionTone, threadTone, threadToneLabel } from "../state/status";
import { store, useApp } from "../state/store";
import { type GroupPlace, showsProjectLabel } from "../state/threadList";
import { ThreadBadges } from "../ui/badges";
import { AgentMarkView, ThreadMenu } from "../ui/kit";
import { StatusDot } from "../ui/kit/StatusMark";
import { plural, relativeTime } from "../util/format";
import type { DragState } from "./useThreadDrag";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const INDENT = 14;
const MAX_INDENT = 4;
/** Where the middle of a root's dot is: its padding, its border, half the dot. */
const GUIDE_X = 8 + 1 + 4 - 0.5;
/** How far down a row the middle of its dot is: border, padding, half a line. */
const DOT_Y = 1 + 6 + 10;

export function ThreadRow({
  row,
  place,
  groupKey,
  pinned,
  now,
  drag,
  onPointerDown,
  wasDragged,
}: {
  row: TreeRow;
  /** Null outside a group (search results): the row then always names its project. */
  place: GroupPlace | null;
  groupKey: string | null;
  pinned: boolean;
  now: number;
  drag: DragState | null;
  onPointerDown?: (event: PointerEvent) => void;
  wasDragged: () => boolean;
}) {
  const { thread, depth, children } = row;
  const seen = useApp((state) => state.seen);
  const selected = useApp((state) => state.selected) === thread.id;
  const plugins = useApp((state) => state.allPlugins);
  const unread = isUnread(thread, seen);
  const mark = agentMark(plugins, thread.provider);
  const indent = Math.min(depth, MAX_INDENT);
  const over = drag?.over?.target === thread.id ? drag.over : null;
  const landing = over && drag?.drop && "parent" in drag.drop ? over.zone : null;
  const status = rowStatus(thread, unread);
  const labelled = showsProjectLabel(thread, place);
  return (
    <div
      data-thread-id={thread.id}
      data-group={groupKey ?? undefined}
      className={cn(
        "relative select-none [-webkit-touch-callout:none] pointer-fine:touch-none",
        drag?.id === thread.id && "opacity-40",
        landing === "into" && "rounded-md bg-primary/15 outline outline-1 outline-primary",
      )}
      onPointerDown={onPointerDown}
    >
      {landing === "beside" && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-1 bottom-0 z-10 h-0.5 rounded bg-primary"
          style={{ left: `${8 + indent * INDENT}px` }}
        />
      )}
      {Array.from({ length: indent }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 border-l border-muted-foreground/30"
          style={{ left: `${GUIDE_X + level * INDENT}px` }}
        />
      ))}
      {indent > 0 && (
        <span
          aria-hidden
          className="pointer-events-none absolute border-t border-muted-foreground/30"
          style={{ left: `${GUIDE_X + (indent - 1) * INDENT}px`, top: `${DOT_Y}px`, width: `${INDENT - 6}px` }}
        />
      )}
      {/* A long press on a phone opens the same menu as a right click. */}
      <ThreadMenu
        thread={thread}
        render={
          <button
            className={cn(
              "thread-row items-start narrow:min-h-touch",
              selected && "selected",
              thread.archived && "archived",
              depth > 0 && "child",
            )}
            style={depth > 0 ? { paddingLeft: `${8 + indent * INDENT}px` } : undefined}
            aria-current={selected ? "true" : undefined}
            onClick={() => {
              if (!wasDragged()) store().select(thread.id);
            }}
          />
        }
      >
        <StatusDot
          tone={threadTone(thread, seen)}
          title={threadToneLabel(thread, seen)}
          className={cn("mt-1.5", depth > 0 && "size-[7px]")}
        />
        <span
          className={cn(
            "line-clamp-2 min-w-0 break-words",
            unread && "font-semibold",
            depth > 0 && "text-[13px]",
            depth > 0 && !unread && !selected && "text-foreground/80",
          )}
        >
          {threadTitle(thread)}
        </span>
        <span className="flex items-center gap-1 pt-px text-meta text-muted-foreground tabular-nums">
          {pinned && <PinIcon aria-label="Pinned" className="size-3 text-faint" />}
          {relativeTime(thread.updated_at, now)}
        </span>
        <span className={cn("thread-meta flex min-w-0 items-center gap-1.5", children > 0 && "mr-12")}>
          <AgentMark mark={mark} />
          {/* The project always stays; ProjectLabel decides which of the two gives way first. */}
          {labelled && (
            <ProjectLabel thread={thread} beside={status === null ? "nothing" : status.tone === "quiet" ? "quiet" : "loud"} />
          )}
          {!labelled && thread.environment && <GitBranchIcon aria-label="In a worktree" className="size-3 flex-none" />}
          {status && <StatusText status={status} separated={labelled} />}
          <ThreadBadges thread={thread} className="ml-auto inline-flex shrink-0 items-center gap-1.5" />
        </span>
      </ThreadMenu>
      {children > 0 && <FamilyToggle row={row} />}
    </div>
  );
}

function AgentMark({ mark }: { mark: Mark }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex flex-none text-muted-foreground" />}>
        <AgentMarkView mark={mark} />
      </TooltipTrigger>
      <TooltipContent side="right">{mark.name}</TooltipContent>
    </Tooltip>
  );
}

function ProjectLabel({ thread, beside }: { thread: Thread; beside: "nothing" | "quiet" | "loud" }) {
  // Beside what the agent is doing the project keeps up to its share of the row and the
  // status is cut first; beside a question or a failure it takes what the status leaves.
  const width = beside === "quiet" ? "max-w-[55%] flex-none" : "";
  const project = threadProject(thread);
  // Until it is ready, a worktree thread still works in the checkout itself.
  const worktree = thread.environment?.state === "ready" && thread.cwd !== project.path;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={`flex min-w-0 items-center gap-1 ${width}`} />}>
        <span className="min-w-0 truncate">{project.name}</span>
        {thread.environment && <GitBranchIcon aria-label="In a worktree" className="size-3 flex-none" />}
      </TooltipTrigger>
      <TooltipContent side="right" className="flex-col items-start gap-0.5 break-all">
        <span>{project.path}</span>
        {thread.environment && (
          <span className="opacity-70">{worktree ? `In a worktree: ${thread.cwd}` : "In a worktree"}</span>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function StatusText({ status, separated }: { status: RowStatus; separated: boolean }) {
  const tone = { waiting: "font-medium text-info", failed: "font-medium text-destructive", quiet: "" }[status.tone];
  // A quiet status takes what is left and is cut first. A loud one is short and keeps its
  // width up to most of the row, so the project gives way to it but never wholly.
  const room = status.tone === "quiet" ? "min-w-0 flex-1" : "max-w-[60%] min-w-0 flex-none";
  return (
    <span className={`flex items-center gap-1.5 ${room}`} title={status.text}>
      {separated && (
        <span aria-hidden className="flex-none">
          ·
        </span>
      )}
      <span className={cn("min-w-0 truncate", tone)}>{status.text}</span>
    </span>
  );
}

/** Folded, it counts every hidden descendant and shows their most pressing state, so a
 *  child asking for an answer is not lost under a collapsed parent. */
function FamilyToggle({ row }: { row: TreeRow }) {
  const { thread, children, collapsed, hidden, hiddenAttention } = row;
  const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;
  const count = collapsed ? hidden : children;
  const label = `${collapsed ? "Show" : "Hide"} ${plural(count, "thread")} it started`;
  const pressing = hiddenAttention && hiddenAttention !== "idle" && hiddenAttention !== "archived" ? hiddenAttention : null;
  return (
    <Button
      variant="ghost"
      size="xs"
      className="absolute right-1 bottom-1 h-5 gap-1 px-1 text-muted-foreground tabular-nums"
      aria-label={label}
      aria-expanded={!collapsed}
      title={pressing ? `${label}\nAmong them: ${attentionLabel[pressing].toLowerCase()}` : label}
      // A press on the toggle is not the start of dragging its row.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => store().toggleCollapsed(thread.id)}
    >
      {collapsed && pressing && <StatusDot tone={attentionTone[pressing]} className="size-1.5" />}
      <GitForkIcon aria-hidden className="size-3" />
      {count}
      <Chevron aria-hidden className="size-3" />
    </Button>
  );
}

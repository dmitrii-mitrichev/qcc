import { ChevronDownIcon } from "lucide-react";
import { useMemo, useState } from "react";

import type { Thread } from "../../api/protocol.gen";
import { type Attention, attentionOf } from "../../state/selectors";
import { activityOf, turnSummary } from "../../state/stats";
import { attentionTone } from "../../state/status";
import { type ToolRow, byServer, ofKind, rowLabel, toolsOfTimeline, topRows } from "../../state/tools";
import { StatusBadge } from "../../ui/kit";
import type { ThreadContext } from "../../ui/registry";
import { clock, elapsed, plural } from "../../util/format";
import { useNow } from "../../util/useNow";
import { ShareBar } from "../metrics/parts";
import { Fact, Quiet, Section, Stat } from "./Facts";
import { cn } from "@/lib/utils";

const LISTED = 6;

/** "0s" would read as nothing. */
export const duration = (ms: number) => (ms > 0 && ms < 1000 ? "<1s" : elapsed(ms));

export const statusWord: Record<Attention, string> = {
  active: "Running",
  waiting: "Waiting",
  failed: "Failed",
  idle: "Idle",
  archived: "Archived",
};

const turnWord = { completed: "Completed", failed: "Failed", interrupted: "Interrupted" } as const;

export function ActivityPanel({ thread, timeline }: ThreadContext) {
  const activity = useMemo(() => activityOf(timeline?.entries ?? []), [timeline?.entries]);
  const tools = useMemo(() => toolsOfTimeline(timeline?.entries ?? []), [timeline?.entries]);
  const turns = useMemo(() => turnSummary(timeline?.stats.turns ?? []), [timeline?.stats.turns]);
  const now = useNow(turns.running !== null ? 1000 : 60_000);
  if (!timeline) {
    return (
      <Section title="Activity">
        <Quiet>Loading…</Quiet>
      </Section>
    );
  }
  const ended = turns.completed + turns.failed + turns.interrupted;
  const last = timeline.stats.turns.at(-1);
  const programs = ofKind(tools, "commands");
  const programRuns = programs.reduce((sum, row) => sum + row.calls, 0);

  return (
    <>
      <Section title="Activity" aside={<ThreadStatus thread={thread} />}>
        {last && (
          <div className="flex flex-col rounded-card border bg-card px-4 py-3">
            <span className="text-meta text-muted-foreground tabular-nums">
              {turns.running !== null ? "Current turn" : "Last turn"} · #{turns.count}
            </span>
            <span className={cn("text-4xl leading-tight font-semibold tracking-tight tabular-nums", turns.running === null && "text-3xl")}>
              {turns.running !== null ? clock(now - turns.running) : duration(Math.max(0, (last.endedAt ?? last.startedAt) - last.startedAt))}
            </span>
            <span className="text-meta text-muted-foreground">
              {turns.running !== null ? "Elapsed time" : last.status ? turnWord[last.status] : "Ended"}
            </span>
          </div>
        )}
        <div className="grid grid-cols-2 gap-item">
          <Stat label="Turns completed">{turns.completed}</Stat>
          <Stat label="Commands">
            {activity.commands}
            {activity.failedCommands > 0 && (
              <span className="ml-1.5 text-meta font-normal text-destructive">{activity.failedCommands} failed</span>
            )}
          </Stat>
          <Stat label="Time working">{duration(turns.working)}</Stat>
          <Stat label="Program runs">{programRuns}</Stat>
        </div>
        {(turns.failed > 0 || turns.interrupted > 0 || ended > 0 || activity.errors > 0 || activity.unanswered > 0) && (
          <div className="flex flex-col gap-1">
            {turns.failed > 0 && <Fact label="Failed turns">{turns.failed}</Fact>}
            {turns.interrupted > 0 && <Fact label="Interrupted turns">{turns.interrupted}</Fact>}
            {ended > 0 && <Fact label="Average turn">{duration(turns.working / ended)}</Fact>}
            {ended > 1 && <Fact label="Longest turn">{duration(turns.longest)}</Fact>}
            {activity.errors > 0 && <Fact label="Errors">{activity.errors}</Fact>}
            {activity.unanswered > 0 && (
              <Fact label="Unanswered questions" title={`Of ${activity.questions} questions and approvals in all`}>
                {activity.unanswered}
              </Fact>
            )}
          </div>
        )}
      </Section>
      <BarSection title="Programs run" rows={programs} noun="program" />
      <BarSection title="Tools" rows={tools.filter((row) => row.kind === "tool")} noun="tool" />
      <McpSection rows={tools} />
      <BarSection title="Skills used" rows={ofKind(tools, "skills")} noun="skill" />
    </>
  );
}

function ThreadStatus({ thread }: { thread: Thread }) {
  const attention = attentionOf(thread);
  return (
    <StatusBadge tone={attentionTone[attention]} className={cn("text-meta", attention === "active" && "text-primary")}>
      {statusWord[attention]}
    </StatusBadge>
  );
}

function useTitle(row: ToolRow): string {
  const parts = [`${row.calls} ${row.calls === 1 ? "use" : "uses"}`];
  if (row.failed > 0) parts.push(`${row.failed} failed`);
  if (row.declined > 0) parts.push(`${row.declined} declined`);
  if (row.interrupted > 0) parts.push(`${row.interrupted} interrupted`);
  if (row.calls > 0 && row.durationMs > 0) parts.push(`average ${duration(row.durationMs / row.calls)}`);
  if (row.longestMs > 0) parts.push(`longest ${duration(row.longestMs)}`);
  return parts.join(", ");
}

type BarRow = { key: string; label: string; calls: number; failed: number; title?: string };

/** The most used first, each with a bar against the most used; the rest folded into "Other". */
function BarList({ rows, noun }: { rows: readonly BarRow[]; noun: string }) {
  const [all, setAll] = useState(false);
  const { top, rest, otherCalls } = topRows(rows, LISTED);
  const shown = all ? rows : top;
  const most = Math.max(1, ...rows.map((row) => row.calls));
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="flex flex-col gap-1.5">
        {shown.map((row) => (
          <Bar key={row.key} label={row.label} calls={row.calls} failed={row.failed} share={row.calls / most} title={row.title} />
        ))}
        {!all && rest.length > 0 && (
          <Bar label="Other" calls={otherCalls} failed={0} share={otherCalls / most} quiet title={plural(rest.length, noun)} />
        )}
      </ul>
      {rest.length > 0 && (
        <button
          type="button"
          data-slot="show-all"
          className="flex min-h-8 cursor-pointer items-center gap-1 self-start rounded-control text-meta text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none narrow:min-h-touch"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `View all ${plural(rows.length, noun)}`}
          <ChevronDownIcon className={cn("size-3.5 transition-transform duration-(--motion-fast)", all && "rotate-180")} />
        </button>
      )}
    </div>
  );
}

function Bar(props: { label: string; calls: number; failed: number; share: number; quiet?: boolean; title?: string }) {
  const { label, calls, failed, share, quiet, title } = props;
  return (
    <li className="grid grid-cols-[minmax(0,6.5rem)_1fr_auto] items-center gap-3 text-sm" title={title ?? `${label}: ${calls}`}>
      <span className={cn("truncate", quiet && "text-muted-foreground")}>{label}</span>
      <ShareBar share={share} fill={quiet ? "bg-muted-foreground/45" : "bg-muted-foreground"} className="bg-border" />
      <span className="min-w-6 text-right tabular-nums">
        {calls}
        {failed > 0 && <span className="ml-1 text-meta text-destructive">({failed} failed)</span>}
      </span>
    </li>
  );
}

function BarSection({ title, rows, noun }: { title: string; rows: readonly ToolRow[]; noun: string }) {
  if (rows.length === 0) return null;
  const total = rows.reduce((sum, row) => sum + row.calls, 0);
  return (
    <Section title={title} aside={`${total} total`}>
      <BarList
        noun={noun}
        rows={rows.map((row) => ({
          key: row.key,
          label: rowLabel(row),
          calls: row.calls,
          failed: row.failed,
          title: `${rowLabel(row)}: ${useTitle(row)}`,
        }))}
      />
    </Section>
  );
}

function McpSection({ rows }: { rows: readonly ToolRow[] }) {
  const servers = byServer(rows);
  if (servers.length === 0) return null;
  const tools = ofKind(rows, "mcp");
  return (
    <Section title="MCP calls" aside={`${servers.reduce((sum, server) => sum + server.calls, 0)} total`}>
      <BarList
        noun="server"
        rows={servers.map((server) => ({
          key: server.server,
          label: server.server,
          calls: server.calls,
          failed: server.failed,
          title: `${server.server}: ${plural(server.tools, "tool")} used`,
        }))}
      />
      <ul className="flex flex-col gap-0.5 border-l pl-3 text-meta text-muted-foreground">
        {tools.slice(0, LISTED).map((row) => (
          <li key={row.key} className="flex justify-between gap-3" title={useTitle(row)}>
            <span className="min-w-0 truncate">{rowLabel(row)}</span>
            <span className="tabular-nums">{row.calls}</span>
          </li>
        ))}
        {tools.length > LISTED && <li>and {plural(tools.length - LISTED, "more tool")}</li>}
      </ul>
    </Section>
  );
}

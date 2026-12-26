import { ArrowUpRightIcon, ChevronDownIcon, ChevronRightIcon, InfoIcon, SettingsIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ProviderInfo, Settings, Thread } from "../../api/protocol.gen";
import { type ThreadMcpRow, mcpServersOf, threadMcpRows, threadMcpState, threadMcpSummary } from "../../state/mcp";
import { agentMark } from "../../state/selectors";
import { mcpStateTone } from "../../state/status";
import { store, useApp } from "../../state/store";
import { AgentMarkView, StatusDot } from "../../ui/kit";
import { Section } from "../insights/Facts";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { MCP_VIEW, openMcpDetails } from "./open";
import { McpSignInButton } from "./McpSignIn";
import { MCP_ROW_BUTTON, McpOverallBadge, McpRows, McpServerIcon } from "./parts";

/** Reported, kept off, or set up in qcc. */
export function hasThreadMcp(thread: Thread, settings: Settings | undefined): boolean {
  return (
    (thread.mcp_servers ?? []).length > 0 ||
    (thread.mcp_disabled ?? []).length > 0 ||
    mcpServersOf(settings).some(([, server]) => !server.disabled)
  );
}

/** The thread's servers, as on the MCP screen; but switches here turn a server off in this thread alone. */
export function ThreadMcp({ thread, provider }: { thread: Thread; provider: ProviderInfo | undefined }) {
  const settings = useApp((state) => state.settings?.settings);
  const plugins = useApp((state) => state.allPlugins);
  const rows = threadMcpRows(thread, settings);
  const live = provider?.capabilities.mcp_live ?? false;
  const managed = rows.filter((row) => row.ours);
  const agents = rows.filter((row) => !row.ours);
  const mark = agentMark(plugins, thread.provider);
  const summary = threadMcpSummary(rows);
  const manage = () => store().openView(MCP_VIEW);

  const aside = (
    <Button variant="ghost" size="icon-xs" className="text-muted-foreground" title="MCP servers settings" aria-label="MCP servers settings" onClick={manage}>
      <SettingsIcon />
    </Button>
  );
  return (
    <Section title="MCP servers" aside={aside}>
      {summary.length > 0 && (
        <ul className="-mt-1 flex flex-wrap gap-x-3 gap-y-1 text-meta text-muted-foreground" aria-label="Servers by state">
          {summary.map((part) => (
            <li key={part.state} className="flex items-center gap-1.5 tabular-nums">
              <StatusDot tone={part.state === "unreported" ? "muted" : mcpStateTone[part.state]} />
              {part.label}
            </li>
          ))}
        </ul>
      )}
      {managed.length > 0 && (
        <Group title="Managed by qcc" count={String(managed.length)}>
          {managed.map((row) => (
            <ServerRow key={row.name} row={row} thread={thread} live={live} />
          ))}
        </Group>
      )}
      {agents.length > 0 && (
        <Group
          title={
            <>
              <AgentMarkView mark={mark} className="text-primary" />
              {mark.name}
            </>
          }
          count={agents.length === 1 ? "1 server" : `${agents.length} servers`}
        >
          {agents.map((row) => (
            <ServerRow key={row.name} row={row} thread={thread} live={live} />
          ))}
        </Group>
      )}
      <Tooltip>
        <TooltipTrigger
          delay={300}
          render={<p tabIndex={0} className="flex items-center gap-1.5 self-start text-meta text-muted-foreground" />}
        >
          <InfoIcon aria-hidden className="size-3.5 flex-none" />
          qcc switches affect this thread only.
        </TooltipTrigger>
        <TooltipContent className="max-w-64">
          Not the threads it starts.{" "}
          {live
            ? "A switch takes effect at once."
            : "The session starts again with the change, after the running turn, and goes on where it was."}{" "}
          Change the agent's own servers in the agent itself.
        </TooltipContent>
      </Tooltip>
      <Button variant="outline" className="w-full narrow:h-11" onClick={manage}>
        <SettingsIcon /> Manage MCP servers <ArrowUpRightIcon className="text-muted-foreground" />
      </Button>
    </Section>
  );
}

function Group({ title, count, children }: { title: ReactNode; count: string; children: ReactNode }) {
  return (
    <Collapsible defaultOpen className="flex flex-col gap-item">
      <CollapsibleTrigger className="group flex min-h-8 cursor-pointer items-center gap-1.5 rounded-control px-1 text-left text-sm font-medium hover:bg-card focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none narrow:min-h-touch">
        <ChevronDownIcon className="size-4 flex-none text-muted-foreground transition-transform duration-(--motion-fast) group-not-data-[panel-open]:-rotate-90" />
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">{title}</span>
        <span className="flex-none text-meta font-normal text-muted-foreground tabular-nums">{count}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <McpRows>{children}</McpRows>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ServerRow({ row, thread, live }: { row: ThreadMcpRow; thread: Thread; live: boolean }) {
  const server = useApp((state) => state.settings?.settings.mcp_servers?.[row.name]);
  const state = threadMcpState(row);
  const transport = server ? (server.transport.type === "http" ? "HTTP" : "stdio") : null;
  const note = row.pending
    ? "Kept off in this thread; the session has not taken the change yet."
    : row.pendingOn && !live
      ? "On again from the thread's next session."
      : row.status?.state === "needs-auth" && !row.off
        ? server?.oauth
          ? "qcc signs in to it; every thread gets it once signed in."
          : "Sign in to it in the agent itself; the next session picks it up."
        : null;
  const signIn = !!server?.oauth && row.status?.state === "needs-auth" && !row.off;
  return (
    <li className="@container flex flex-col">
      <div className="flex flex-wrap items-center gap-x-item pr-3">
        <button type="button" data-slot="mcp-row" className={MCP_ROW_BUTTON} aria-label={`${row.name}: details`} onClick={() => openMcpDetails(row.name)}>
          <McpServerIcon server={server} className={cn(row.off && "opacity-60")} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={cn("truncate font-mono text-sm font-medium", row.off && "text-muted-foreground")}>{row.name}</span>
            <span className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
              <McpOverallBadge state={state} />
              {transport && <span className="truncate">· {transport}</span>}
            </span>
          </span>
          <ChevronRightIcon className="size-4 flex-none text-faint" />
        </button>
        {signIn && (
          <span className="@max-xs:order-last @max-xs:basis-full @max-xs:pb-2 @max-xs:pl-14">
            <McpSignInButton name={row.name} size="xs" />
          </span>
        )}
        {/* An agent's own server kept off earlier can be let go, not turned off again. */}
        {(row.ours || row.off) && (
          <Switch
            aria-label={`Use ${row.name} in this thread`}
            title={row.off ? "Off in this thread" : "On in this thread"}
            checked={!row.off}
            onCheckedChange={(on) => void store().setThreadMcp(thread.id, row.name, on)}
          />
        )}
      </div>
      {(note || (row.status?.error && !row.off)) && (
        <div className="flex flex-col gap-1 px-3 pb-2 pl-14">
          {note && <p className="text-meta text-muted-foreground">{note}</p>}
          {row.status?.error && !row.off && (
            <p className="line-clamp-3 text-meta break-all text-destructive" title={row.status.error}>
              {row.status.error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

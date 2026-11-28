import type { ProviderInfo, Settings, Thread } from "../../api/protocol.gen";
import { mcpServersOf, threadMcpRows } from "../../state/mcp";
import { store, useApp } from "../../state/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { McpStateMark } from "./McpState";
import { MCP_VIEW } from "./open";

/** Whether the thread has an MCP server to show or switch: reported, kept off, or set up in qcc. */
export function hasThreadMcp(thread: Thread, settings: Settings | undefined): boolean {
  return (
    (thread.mcp_servers ?? []).length > 0 ||
    (thread.mcp_disabled ?? []).length > 0 ||
    mcpServersOf(settings).some(([, server]) => !server.disabled)
  );
}

/** The MCP servers of the thread's session, and switches that keep qcc's off in this thread. */
export function ThreadMcp({ thread, provider }: { thread: Thread; provider: ProviderInfo | undefined }) {
  const settings = useApp((state) => state.settings?.settings);
  const rows = threadMcpRows(thread, settings);
  const live = provider?.capabilities.mcp_live ?? false;

  return (
    <div className="flex w-full flex-col gap-2">
      <p
        className="text-xs text-muted-foreground"
        title={`Not in the threads it starts. ${
          live
            ? "The switch takes effect at once."
            : "The session starts again with the change, after the running turn, and goes on where it was."
        } Change the agent's own servers in the agent itself.`}
      >
        Servers set up in qcc switch for this thread alone.
      </p>
      <ul className="flex flex-col divide-y rounded-lg border bg-card">
        {rows.map((row) => (
          <li key={row.name} className="flex flex-col gap-1 px-3 py-2">
            <div className="flex items-center gap-2">
              <span className={`min-w-0 truncate font-mono text-[13px] font-semibold${row.off ? " text-muted-foreground" : ""}`}>{row.name}</span>
              {row.ours ? (
                <Badge variant="secondary" title="Set up in qcc">
                  qcc
                </Badge>
              ) : (
                <Badge variant="outline" title="From the agent's own configuration">
                  agent
                </Badge>
              )}
              <span className="flex-1" />
              {row.status ? (
                <McpStateMark state={row.status.state} />
              ) : row.off ? (
                <McpStateMark state="disabled" />
              ) : (
                <span className="text-xs text-muted-foreground">Not reported</span>
              )}
              {/* An agent's own server a thread kept off earlier can be let go, not turned off again. */}
              {(row.ours || row.off) && (
                <Switch
                  aria-label={`Use ${row.name} in this thread`}
                  title={row.off ? "Off in this thread" : "On in this thread"}
                  checked={!row.off}
                  onCheckedChange={(on) => void store().setThreadMcp(thread.id, row.name, on)}
                />
              )}
            </div>
            {row.pending && (
              <p className="text-xs text-muted-foreground">Kept off in this thread; the session has not taken the change yet.</p>
            )}
            {row.pendingOn && !live && (
              <p className="text-xs text-muted-foreground">On again from the thread's next session.</p>
            )}
            {row.status?.error && !row.off && (
              <p className="line-clamp-3 text-xs break-all text-destructive" title={row.status.error}>
                {row.status.error}
              </p>
            )}
            {row.status?.state === "needs-auth" && !row.off && (
              <p className="text-xs text-muted-foreground">Sign in to it in the agent itself; the next session picks it up.</p>
            )}
          </li>
        ))}
      </ul>
      <Button variant="ghost" size="sm" className="self-start" onClick={() => store().openView(MCP_VIEW)}>
        Manage MCP servers
      </Button>
    </div>
  );
}

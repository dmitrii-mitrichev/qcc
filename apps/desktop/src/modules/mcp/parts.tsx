import { GlobeIcon, ServerIcon, TerminalIcon } from "lucide-react";
import { useMemo } from "react";

import type { McpServerSettings } from "../../api/protocol.gen";
import { type McpEntry, type McpOverall, mcpEntries, mcpStateLabel, withMcpServer } from "../../state/mcp";
import { mcpStateTone } from "../../state/status";
import { store, useApp } from "../../state/store";
import { StatusBadge } from "../../ui/kit/StatusMark";
import { cn } from "@/lib/utils";

export function useMcpEntries(): { managed: McpEntry[]; agents: McpEntry[] } {
  const settings = useApp((state) => state.settings?.settings);
  const threads = useApp((state) => state.threads);
  return useMemo(() => mcpEntries(Object.values(threads), settings), [threads, settings]);
}

export function setMcpEnabled(name: string, server: McpServerSettings, on: boolean) {
  void store().changeSettings((settings) => withMcpServer(settings, name, { ...server, disabled: on ? undefined : true }));
}

export function removeMcpServer(name: string): Promise<boolean> {
  return store().changeSettings((settings) => withMcpServer(settings, name, null));
}

export function McpServerIcon({ server, className }: { server?: McpServerSettings; className?: string }) {
  const Icon = !server ? ServerIcon : server.transport.type === "http" ? GlobeIcon : TerminalIcon;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 flex-none items-center justify-center rounded-control border bg-muted text-muted-foreground [&_svg]:size-4",
        className,
      )}
    >
      <Icon />
    </span>
  );
}

export const overallLabel: Record<McpOverall, string> = { ...mcpStateLabel, unreported: "Not reported yet" };

export function McpOverallBadge({ state, className }: { state: McpOverall; className?: string }) {
  return (
    <StatusBadge tone={state === "unreported" ? "muted" : mcpStateTone[state]} className={className}>
      {overallLabel[state]}
    </StatusBadge>
  );
}

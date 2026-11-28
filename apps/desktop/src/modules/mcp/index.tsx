// MCP servers: a screen to set up the ones qcc gives every agent and to see how
// they and the agents' own servers are doing. The servers of one thread's session
// are switched in the side panel's Thread tab (`ThreadMcp`).

import { ServerIcon } from "lucide-react";

import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { McpView } from "./McpView";
import { MCP_VIEW, openMcpServer } from "./open";

export const mcpModule: UiModule = {
  id: "core.mcp",
  activate(registry) {
    const connected = () => store().getState().daemon.status === "connected";
    registry.block({
      id: MCP_VIEW,
      title: "MCP servers",
      scope: "app",
      placement: { slot: "views.foot", order: 90 },
      icon: ServerIcon,
      render: McpView,
    });
    registry.command({ id: "mcp.add", title: "Add an MCP server", enabled: connected, run: () => openMcpServer() });
    registry.command({ id: "mcp.open", title: "MCP servers", run: () => store().openView(MCP_VIEW) });
  },
};

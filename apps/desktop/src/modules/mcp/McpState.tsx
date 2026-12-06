import type { McpState } from "../../api/protocol.gen";
import { mcpStateLabel } from "../../state/mcp";
import { mcpStateTone } from "../../state/status";
import { StatusBadge, StatusDot } from "../../ui/kit/StatusMark";

export function McpStateMark({ state, bare, suffix }: { state: McpState; bare?: boolean; suffix?: string }) {
  if (bare) return <StatusDot tone={mcpStateTone[state]} title={mcpStateLabel[state]} />;
  return (
    <StatusBadge tone={mcpStateTone[state]} className="text-xs" title={mcpStateLabel[state]}>
      {mcpStateLabel[state]}
      {suffix}
    </StatusBadge>
  );
}

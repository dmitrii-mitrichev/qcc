import type { AgentWait, Item } from "../api/protocol.gen";
import type { ItemEntry } from "./timeline";

export type SubAgentState = {
  /** Its steps but its thinking: what it did and said. */
  steps: number;
  running: boolean;
  /** Its call returned, and it went on on its own. */
  background: boolean;
  /** Its latest step, while it runs. */
  latest?: ItemEntry;
};

/**
 * A call that runs a sub-agent is under way while it is pending; one in the background
 * runs on after its call settled, for as long as its wait stands.
 */
export function subAgentState(item: Item, steps: readonly ItemEntry[] | undefined, waits: readonly AgentWait[] | undefined): SubAgentState {
  const wait = item.type === "tool" ? item.subagent?.wait : undefined;
  const background = wait !== undefined && wait !== null;
  const running = item.status === "pending" || (background && (waits ?? []).some((known) => known.id === wait));
  const list = steps ?? [];
  return {
    steps: list.filter((entry) => entry.item.type !== "reasoning").length,
    running,
    background,
    latest: running ? list.at(-1) : undefined,
  };
}

import { describe, expect, it } from "vitest";

import type { EventPayload, Item, ThreadEvent } from "../api/protocol.gen";
import { spentLabels, subAgentState } from "./subagents";
import { applyEvents, emptyTimeline } from "./timeline";

function events(...payloads: EventPayload[]): ThreadEvent[] {
  return payloads.map((payload, index) => ({ thread_id: "t", seq: index + 1, ts: 1000 + index, ...payload }));
}

const call = (status: Item["status"], wait?: string): Item => ({
  id: "a",
  status,
  type: "tool",
  name: "Agent",
  input: {},
  subagent: { description: "Look around", kind: "Explore", ...(wait ? { wait } : {}) },
});

const search = (status: Item["status"]): Item => ({ id: "s", status, parent: "a", type: "search", query: "x" });

describe("sub-agents", () => {
  it("keeps a sub-agent's steps under its call and out of the timeline", () => {
    const timeline = applyEvents(
      emptyTimeline,
      events(
        { type: "turn/started", turn_id: "u" },
        { type: "item/started", turn_id: "u", item: call("pending") },
        { type: "item/started", turn_id: "u", item: search("pending") },
        { type: "item/started", turn_id: "u", item: { id: "m", status: "pending", parent: "a", type: "agentMessage", text: "" } },
        { type: "item/text/delta", item_id: "m", text: "Found" },
        { type: "item/completed", turn_id: "u", item: search("completed") },
      ),
    );
    expect(timeline.entries.map((entry) => entry.kind === "item" && entry.item.id)).toEqual(["a"]);
    expect(timeline.steps.a?.map((entry) => entry.item)).toEqual([
      search("completed"),
      { id: "m", status: "pending", parent: "a", type: "agentMessage", text: "Found" },
    ]);
    expect(timeline.steps.a?.[0]?.endTs).toBe(1005);
    const state = subAgentState(call("pending"), timeline.steps.a, []);
    expect(state).toMatchObject({ steps: 2, running: true, background: false });
    expect(state.latest?.item.id).toBe("m");
  });

  it("counts a sub-agent in the background as running while its wait stands", () => {
    const waits = [{ id: "w", kind: "agent" as const, label: "Look around" }];
    expect(subAgentState(call("completed", "w"), [], waits)).toMatchObject({ running: true, background: true });
    expect(subAgentState(call("completed", "w"), [], [])).toMatchObject({ running: false, background: true });
    expect(subAgentState(call("completed"), [], waits).running).toBe(false);
  });
});

describe("what a sub-agent spent", () => {
  it("is short on its line and whole in the hint", () => {
    expect(spentLabels({ description: "x", tokens: 20666, tool_uses: 1, duration_ms: 3148 })).toEqual({
      short: "20.7k tokens",
      full: "20,666 tokens · 1 tool call · 3.1 s",
    });
    expect(spentLabels({ description: "x", tool_uses: 2 })).toEqual({ short: "2 tool calls", full: "2 tool calls" });
    expect(spentLabels({ description: "x" })).toBeNull();
  });
});

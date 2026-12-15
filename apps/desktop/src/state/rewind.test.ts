import { describe, expect, it } from "vitest";

import type { EventPayload, ForkSupport, Thread, ThreadEvent } from "../api/protocol.gen";
import { type Agent, rewindBlocker } from "./fork";
import { settledEdits } from "./stats";
import { applyEvents, emptyTimeline, rewoundEntries } from "./timeline";

function fold(...payloads: EventPayload[]) {
  const events: ThreadEvent[] = payloads.map((payload, index) => ({ thread_id: "t", seq: index + 1, ts: index, ...payload }));
  return applyEvents(emptyTimeline, events);
}

const created: EventPayload = {
  type: "thread/created",
  thread: { id: "t", provider: "echo", cwd: "/w", status: "idle", created_at: 0, updated_at: 0, last_seq: 0 } as Thread,
};
const session: EventPayload = { type: "session/started", provider_session: "s1", resumed: false };

/** A turn of four events whose reply is `r<n>`; its `turn/completed` is at `start + 4`. */
function turn(n: number): EventPayload[] {
  return [
    { type: "input/submitted", text: `prompt ${n}` },
    { type: "turn/started", turn_id: `u${n}` },
    { type: "item/completed", turn_id: `u${n}`, item: { id: `r${n}`, status: "completed", type: "agentMessage", text: `re ${n}` } },
    { type: "turn/completed", turn_id: `u${n}`, status: "completed", point: `p${n}` },
  ];
}

// created, session, then turns 1..3: turn n completes at seq 2 + 4n.
const ends = (n: number) => 2 + 4 * n;
const rewound = (n: number): EventPayload => ({
  type: "thread/rewound",
  turn_id: `u${n}`,
  number: n,
  turn_seq: ends(n),
  provider_session: "s1",
  point: `p${n}`,
});

const agent = (fork: ForkSupport): Agent => ({ name: "Echo", capabilities: { resume: true, steer: false, fork } });

describe("rewinds", () => {
  it("fold the turns after the turn gone back to, until undone", () => {
    const base = [created, session, ...turn(1), ...turn(2), ...turn(3)];
    const timeline = fold(...base, rewound(1));
    const keys = rewoundEntries(timeline);
    // Turns 2 and 3: their messages and replies.
    expect([...keys.keys()].sort()).toEqual(["11", "7", "r2", "r3"]);
    expect(new Set(keys.values())).toEqual(new Set([String(base.length + 1)]));
    expect(timeline.turns.ended.map((turn) => turn.rewound !== undefined)).toEqual([false, true, true]);
    expect(timeline.undoableRewind).toBe(base.length + 1);
    const mark = timeline.entries.at(-1);
    expect(mark).toMatchObject({ kind: "rewind", number: 1, undone: false });

    const undone = fold(...base, rewound(1), { type: "thread/rewind-undone", rewind_seq: base.length + 1, provider_session: "s1" });
    expect(rewoundEntries(undone).size).toBe(0);
    expect(undone.turns.ended.every((turn) => turn.rewound === undefined)).toBe(true);
    expect(undone.undoableRewind).toBeUndefined();
    expect(undone.entries.find((entry) => entry.kind === "rewind")).toMatchObject({ undone: true });
  });

  it("with the files make views of the files read them again", () => {
    const base = [created, session, ...turn(1), ...turn(2)];
    const files = { environment: "git-worktree", restored: "c1", saved: "c2", changed: 2 };
    const plain = fold(...base, rewound(1));
    const withFiles = fold(...base, { ...rewound(1), files } as EventPayload);
    expect(settledEdits(withFiles.entries)).toBe(settledEdits(plain.entries) + 1);
    const undone = fold(...base, { ...rewound(1), files } as EventPayload, {
      type: "thread/rewind-undone",
      rewind_seq: base.length + 1,
      files,
    });
    expect(settledEdits(undone.entries)).toBe(settledEdits(plain.entries) + 2);
  });

  it("can no longer be undone once a turn started, and a rewind to a rewound turn brings its turns back", () => {
    const base = [created, session, ...turn(1), ...turn(2), ...turn(3)];
    const later = fold(...base, rewound(1), { type: "turn/started", turn_id: "u4" });
    expect(later.undoableRewind).toBeUndefined();
    const back = fold(...base, rewound(1), rewound(2));
    expect(back.turns.ended.map((turn) => turn.rewound !== undefined)).toEqual([false, false, true]);
    expect(rewoundEntries(back).has("r2")).toBe(false);
    expect(rewoundEntries(back).has("r3")).toBe(true);
  });

  it("say why a reply cannot be rewound to", () => {
    const timeline = fold(created, session, ...turn(1), ...turn(2));
    const [first] = timeline.turns.ended;
    expect(rewindBlocker(timeline.turns, first!, "echo", agent("any"))).toBeNull();
    expect(rewindBlocker(timeline.turns, first!, "echo", agent("latest"))).toMatch(/only to its latest reply/);
    expect(rewindBlocker(timeline.turns, first!, "codex", agent("any"))).toMatch(/another agent/);
    expect(rewindBlocker(timeline.turns, first!, "echo", agent("none"))).toMatch(/cannot go back/);
    const running = fold(created, session, ...turn(1), { type: "turn/started", turn_id: "u2" });
    expect(rewindBlocker(running.turns, running.turns.ended[0]!, "echo", agent("any"))).toMatch(/A turn is running/);
    const reset = fold(created, session, ...turn(1), { type: "thread/reset" });
    expect(rewindBlocker(reset.turns, reset.turns.ended[0]!, "echo", agent("any"))).toMatch(/afresh/);
  });
});

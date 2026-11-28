import { describe, expect, it } from "vitest";

import {
  type TabsByThread,
  activate,
  close,
  closeAll,
  closeOthers,
  open,
  openTabId,
  parseTabs,
  prune,
  serializeTabs,
  tabsOf,
  withKnownKinds,
} from "./openTabs";

const file = (path: string, line?: number) => ({ kind: "file", key: path, params: line ? { path, line } : { path } });
const ids = (state: TabsByThread, thread = "t1") => tabsOf(state, thread).open.map((tab) => tab.key);
const active = (state: TabsByThread, thread = "t1") => tabsOf(state, thread).active;

describe("open tabs", () => {
  it("opens a tab and shows it", () => {
    const state = open({}, "t1", file("a.rs"));
    expect(ids(state)).toEqual(["a.rs"]);
    expect(active(state)).toBe(openTabId("file", "a.rs"));
  });

  it("shows the tab already open for the same key, with the new parameters", () => {
    let state = open({}, "t1", file("a.rs"));
    state = open(state, "t1", file("b.rs"));
    state = open(state, "t1", file("a.rs", 42));
    expect(ids(state)).toEqual(["a.rs", "b.rs"]);
    expect(active(state)).toBe(openTabId("file", "a.rs"));
    const tab = tabsOf(state, "t1").open[0];
    expect(tab?.params).toEqual({ path: "a.rs", line: 42 });
    expect(tab?.opened).toBe(2);
  });

  it("puts a new tab right after the one shown", () => {
    let state = open({}, "t1", file("a"));
    state = open(state, "t1", file("b"));
    state = activate(state, "t1", openTabId("file", "a"));
    state = open(state, "t1", file("c"));
    expect(ids(state)).toEqual(["a", "c", "b"]);
    // From a block, at the end.
    state = activate(state, "t1", "timeline");
    state = open(state, "t1", file("d"));
    expect(ids(state)).toEqual(["a", "c", "b", "d"]);
  });

  it("keeps each thread's tabs and the tab shown apart", () => {
    let state = open({}, "t1", file("a"));
    state = activate(state, "t2", "changes");
    expect(ids(state, "t2")).toEqual([]);
    expect(active(state, "t2")).toBe("changes");
    expect(active(state)).toBe(openTabId("file", "a"));
  });

  it("shows a neighbour when the tab shown closes, and the last block after the last", () => {
    let state = activate({}, "t1", "changes");
    for (const path of ["a", "b", "c"]) state = open(state, "t1", file(path));
    state = activate(state, "t1", openTabId("file", "b"));
    state = close(state, "t1", [openTabId("file", "b")]);
    expect(active(state)).toBe(openTabId("file", "c"));
    state = close(state, "t1", [openTabId("file", "c")]);
    expect(active(state)).toBe(openTabId("file", "a"));
    state = close(state, "t1", [openTabId("file", "a")]);
    expect(active(state)).toBe("changes");
    expect(ids(state)).toEqual([]);
  });

  it("closes a tab not shown without changing what is shown", () => {
    let state = open({}, "t1", file("a"));
    state = open(state, "t1", file("b"));
    state = close(state, "t1", [openTabId("file", "a")]);
    expect(active(state)).toBe(openTabId("file", "b"));
    expect(close(state, "t1", ["tab:file:nothing"])).toBe(state);
  });

  it("closes the others and all", () => {
    let state = open({}, "t1", file("a"));
    state = open(state, "t1", file("b"));
    state = open(state, "t1", file("c"));
    const others = closeOthers(state, "t1", openTabId("file", "a"));
    expect(ids(others)).toEqual(["a"]);
    expect(active(others)).toBe(openTabId("file", "a"));
    const none = closeAll(state, "t1");
    expect(ids(none)).toEqual([]);
    expect(active(none)).toBeNull();
    // Nothing is left to remember for that thread.
    expect(none).toEqual({});
  });

  it("lets go of threads that are gone", () => {
    let state = open({}, "t1", file("a"));
    state = open(state, "t2", file("b"));
    state = prune(state, (thread) => thread === "t2");
    expect(Object.keys(state)).toEqual(["t2"]);
  });

  it("drops tabs of kinds nobody draws", () => {
    let state = activate({}, "t1", "changes");
    state = open(state, "t1", { kind: "gone", key: "x", params: {} });
    state = open(state, "t1", file("a"));
    state = activate(state, "t1", openTabId("gone", "x"));
    state = withKnownKinds(state, (kind) => kind === "file");
    expect(ids(state)).toEqual(["a"]);
    expect(active(state)).toBe("changes");
  });

  it("round-trips through storage and leaves out what is malformed", () => {
    let state = activate({}, "t1", "changes");
    state = open(state, "t1", file("a.rs", 3));
    state = activate(state, "t2", "timeline");
    const read = parseTabs(JSON.parse(JSON.stringify(serializeTabs(state))));
    expect(read).toEqual({
      t1: { ...tabsOf(state, "t1"), open: tabsOf(state, "t1").open.map((tab) => ({ ...tab, opened: 1 })) },
      t2: state.t2,
    });

    const messy = parseTabs({
      t1: {
        open: [
          { kind: "file", key: "a", params: { path: "a" } },
          { kind: "file", key: "a", params: { path: "a" } },
          { kind: 3, key: "b", params: {} },
          { kind: "file", key: "c", params: "no" },
          null,
        ],
        active: "tab:file:missing",
        block: "changes",
      },
      t2: "nonsense",
      t3: { open: [], active: null, block: null },
    });
    expect(Object.keys(messy)).toEqual(["t1"]);
    expect(ids(messy)).toEqual(["a"]);
    expect(active(messy)).toBe("changes");
    expect(parseTabs(null)).toEqual({});
    expect(parseTabs([1, 2])).toEqual({});
  });
});

import { describe, expect, it } from "vitest";

import type { Api } from "../api/api";
import { LIMIT, type Place, amend, settle, startHistory, step, visit } from "./history";
import type { TabParams } from "./openTabs";
import { AppStore } from "./store";

const file = (path: string, params: TabParams = {}): Place => ({
  thread: "t",
  view: null,
  tab: { id: `tab:file:${path}`, open: { kind: "file", key: path, params: { path, ...params } } },
});

describe("history", () => {
  it("goes back and forward, and a new visit drops what was ahead", () => {
    let history = visit(startHistory, { thread: "a", view: null });
    history = visit(history, { thread: "b", view: null });
    history = visit(history, { thread: "b", view: null });
    expect(history.places).toHaveLength(3);

    const back = step(history, -1);
    expect(back?.place.thread).toBe("a");
    expect(step(back!.history, 1)?.place.thread).toBe("b");

    const branched = visit(back!.history, { thread: null, view: "settings" });
    expect(branched.places.map((p) => p.thread ?? p.view)).toEqual([null, "a", "settings"]);
    expect(step(branched, 1)).toBeNull();
  });

  it("tells a thread's tabs apart, and a file at another line, but not the same place twice", () => {
    let history = visit(startHistory, { thread: "t", view: null, tab: null });
    history = visit(history, { thread: "t", view: null, tab: { id: "changes" } });
    history = visit(history, { thread: "t", view: null, tab: { id: "changes" } });
    history = visit(history, file("a.rs", { line: 3 }));
    history = visit(history, file("a.rs", { line: 3 }));
    history = visit(history, file("a.rs", { line: 9 }));
    expect(history.places.map((place) => place.tab?.open?.params.line ?? place.tab?.id ?? null)).toEqual([
      null,
      null,
      "changes",
      3,
      9,
    ]);
  });

  it("settles where the user is in a tab into its place, and elsewhere adds one", () => {
    let history = visit(startHistory, file("a.rs", { line: 3 }));
    // Clicked further down before going to a definition in the same file.
    history = settle(history, file("a.rs", { line: 20, column: 4 }));
    history = visit(history, file("a.rs", { line: 90 }));
    expect(history.places.slice(1).map((place) => place.tab?.open?.params)).toEqual([
      { path: "a.rs", line: 20, column: 4 },
      { path: "a.rs", line: 90 },
    ]);

    // On another tab (the file was closed), settling adds that tab and drops what was ahead.
    const back = step(history, -1)!.history;
    const elsewhere = settle(back, { thread: "t", view: null, tab: { id: "timeline" } });
    expect(elsewhere.places.map((place) => place.tab?.id ?? null)).toEqual([null, "tab:file:a.rs", "timeline"]);
    // Amending, as going back and forward does, never adds.
    expect(amend(back, { thread: "t", view: null, tab: { id: "timeline" } })).toBe(back);
    expect(amend(back, file("a.rs", { line: 25 })).places[1]?.tab?.open?.params.line).toBe(25);
  });

  it("keeps the last hundred places", () => {
    let history = startHistory;
    for (let line = 1; line <= LIMIT + 50; line++) history = visit(history, file("a.rs", { line }));
    expect(history.places).toHaveLength(LIMIT);
    expect(history.index).toBe(LIMIT - 1);
    expect(history.places[0]?.tab?.open?.params.line).toBe(51);
  });
});

function app(): AppStore {
  const api: Api = {
    call: (() => new Promise(() => {})) as Api["call"],
    onNotification: () => () => {},
    onDaemonState: () => () => {},
    daemonState: () => new Promise(() => {}),
  };
  return new AppStore(api, (run) => run());
}

function openFile(store: AppStore, threadId: string, params: { path: string; line?: number; column?: number }) {
  store.openTab(threadId, { kind: "file", key: params.path, params }, { select: true });
}

const shown = (store: AppStore) => {
  const { selected, threadTabs } = store.getState();
  const tabs = selected ? threadTabs[selected] : undefined;
  const open = tabs?.open.find((tab) => tab.id === tabs.active);
  return { thread: selected, tab: tabs?.active ?? null, params: open?.params, opened: open?.opened };
};

describe("going back and forward through a thread's tabs", () => {
  it("comes back to the tab shown before, block or file", () => {
    const store = app();
    store.select("t");
    store.showTab("t", "changes");
    openFile(store, "t", { path: "a.rs", line: 10 });

    store.navigate(-1);
    expect(shown(store)).toMatchObject({ thread: "t", tab: "changes" });
    store.navigate(-1);
    expect(shown(store)).toMatchObject({ thread: "t", tab: null });
    store.navigate(1);
    store.navigate(1);
    expect(shown(store)).toMatchObject({ tab: "tab:file:a.rs", params: { path: "a.rs", line: 10 } });
  });

  it("goes back to where a definition in the same file was asked for, and forward to it", () => {
    const store = app();
    openFile(store, "t", { path: "a.rs" });
    // The viewer says where the user clicked: line 12, at the fifth character.
    let at: TabParams = { path: "a.rs", line: 12, column: 5 };
    store.trackTabPosition("t", "tab:file:a.rs", () => at);
    openFile(store, "t", { path: "a.rs", line: 80 });
    at = { path: "a.rs", line: 80 };

    store.navigate(-1);
    const back = shown(store);
    expect(back.params).toEqual({ path: "a.rs", line: 12, column: 5 });
    // Asked for again, so the viewer scrolls there once more.
    expect(back.opened).toBe(3);
    at = { path: "a.rs", line: 12, column: 5 };
    store.navigate(1);
    expect(shown(store).params).toEqual({ path: "a.rs", line: 80 });
  });

  it("goes back from a definition in another file to the first file where it was left", () => {
    const store = app();
    openFile(store, "t", { path: "a.rs" });
    store.trackTabPosition("t", "tab:file:a.rs", () => ({ path: "a.rs", line: 40, column: 2 }));
    openFile(store, "t", { path: "b.rs", line: 7 });

    store.navigate(-1);
    expect(shown(store)).toMatchObject({ tab: "tab:file:a.rs", params: { path: "a.rs", line: 40, column: 2 } });
    store.navigate(1);
    expect(shown(store)).toMatchObject({ tab: "tab:file:b.rs", params: { path: "b.rs", line: 7 } });
  });

  it("opens a closed tab again with what it was opened with", () => {
    const store = app();
    openFile(store, "t", { path: "a.rs", line: 3 });
    store.showTab("t", "timeline");
    store.closeTabs("t", ["tab:file:a.rs"]);
    expect(store.getState().threadTabs.t?.open).toEqual([]);

    store.navigate(-1);
    expect(shown(store)).toMatchObject({ tab: "tab:file:a.rs", params: { path: "a.rs", line: 3 } });
  });

  it("drops the places ahead on a new one, and still goes between threads", () => {
    const store = app();
    openFile(store, "t", { path: "a.rs" });
    openFile(store, "t", { path: "b.rs" });
    store.navigate(-1);
    openFile(store, "t", { path: "c.rs" });
    store.navigate(1);
    expect(shown(store).tab).toBe("tab:file:c.rs");

    store.select("u");
    store.openView("settings");
    store.navigate(-1);
    expect(shown(store)).toMatchObject({ thread: "u", tab: null });
    store.navigate(-1);
    expect(shown(store)).toMatchObject({ thread: "t", tab: "tab:file:c.rs" });
    store.navigate(-1);
    expect(shown(store).tab).toBe("tab:file:a.rs");
  });

  it("keeps a tab's own switches in its place rather than as places of their own", () => {
    const store = app();
    store.select("t");
    store.openTab("t", { kind: "usages", key: "x", params: { word: "x" } }, { select: true });
    store.openTab("t", { kind: "usages", key: "x", params: { word: "x", wholeWord: false } }, { record: false });
    expect(store.getState().history.places).toHaveLength(3);
    openFile(store, "t", { path: "a.rs" });

    store.navigate(-1);
    expect(shown(store).params).toEqual({ word: "x", wholeWord: false });
  });
});

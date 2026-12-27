import { describe, expect, it } from "vitest";

import type { Api } from "../api/api";
import { pageTab } from "./openTabs";
import { AppStore } from "./store";

const api = { call: () => new Promise(() => {}), onEvent: () => () => {}, onState: () => () => {} } as unknown as Api;

const file = { kind: "file", key: "a.rs", params: { path: "a.rs" } };

function expandedIn(act: (store: AppStore) => void): boolean {
  const store = new AppStore(api, (run) => run());
  store.select("t");
  store.openTab("t", pageTab("1"));
  store.expandPanel("t", true);
  act(store);
  return store.getState().expanded.t ?? false;
}

describe("a side panel that fills the thread's view", () => {
  it("stays while the user is elsewhere, each thread with its own", () => {
    expect(expandedIn((store) => store.select("other"))).toBe(true);
    expect(expandedIn((store) => store.expandPanel("other", false))).toBe(true);
  });

  it("stays from tab to tab, one opened then included", () => {
    expect(expandedIn((store) => store.openTab("t", file))).toBe(true);
    expect(expandedIn((store) => store.showTab("t", null))).toBe(true);
  });

  it("gives way to the conversation when that is asked for", () => {
    expect(expandedIn((store) => store.expandPanel("t", false))).toBe(false);
    expect(expandedIn((store) => store.showChat("t"))).toBe(false);
    expect(expandedIn((store) => store.showCentre("t", "timeline"))).toBe(false);
  });

  it("goes back to the panel by the panel's own key, which shows it", () => {
    const store = new AppStore(api, (run) => run());
    store.select("t");
    store.expandPanel("t", true);
    store.toggleSidePanel();
    const { expanded, sidePanel, sideOverlay } = store.getState();
    expect(expanded).toEqual({});
    expect(sidePanel.open || sideOverlay).toBe(true);
  });
});

describe("a tab opened", () => {
  const hidden = () => {
    const store = new AppStore(api, (run) => run());
    store.select("t");
    if (store.panelShown()) store.toggleSidePanel();
    expect(store.panelShown()).toBe(false);
    return store;
  };

  it("by the user shows the panel", () => {
    const store = hidden();
    store.openTab("t", file);
    expect(store.panelShown()).toBe(true);
  });

  it("by the agent leaves the panel hidden", () => {
    const store = hidden();
    store.addTab("t", pageTab("1"));
    expect(store.panelShown()).toBe(false);
    expect(store.getState().threadTabs.t?.open).toHaveLength(1);
  });

  it("and closed is told to whoever keeps something for it", () => {
    const store = hidden();
    const told: string[] = [];
    store.onTabsClosed((thread, closed) => told.push(...closed.map((tab) => `${thread} ${tab.id}`)));
    store.openTab("t", file);
    store.closeTabs("t", ["tab:file:a.rs"]);
    expect(told).toEqual(["t tab:file:a.rs"]);
  });
});

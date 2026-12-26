import { describe, expect, it } from "vitest";

import type { Api } from "../api/api";
import { AppStore } from "./store";

const api = { call: () => new Promise(() => {}), onEvent: () => () => {}, onState: () => () => {} } as unknown as Api;

function expandedIn(act: (store: AppStore) => void): string | undefined {
  const store = new AppStore(api, (run) => run());
  store.select("t");
  store.expandBlock("t", "page");
  act(store);
  return store.getState().expanded.t;
}

describe("a block that fills the thread's view", () => {
  it("stays while the user is elsewhere, each thread with its own", () => {
    expect(expandedIn((store) => store.select("other"))).toBe("page");
    expect(expandedIn((store) => store.expandBlock("other", null))).toBe("page");
  });

  it("gives way to whatever else is asked for in the thread", () => {
    expect(expandedIn((store) => store.expandBlock("t", null))).toBeUndefined();
    expect(expandedIn((store) => store.showTab("t", "changes"))).toBeUndefined();
    expect(expandedIn((store) => store.openSidePanel("files"))).toBeUndefined();
    expect(expandedIn((store) => store.openSidePanel("page"))).toBe("page");
  });

  it("goes back to the panel by the panel's own key, which shows it", () => {
    const store = new AppStore(api, (run) => run());
    store.select("t");
    store.expandBlock("t", "page");
    store.toggleSidePanel();
    const { expanded, sidePanel, sideOverlay } = store.getState();
    expect(expanded).toEqual({});
    expect(sidePanel.open || sideOverlay).toBe(true);
  });
});

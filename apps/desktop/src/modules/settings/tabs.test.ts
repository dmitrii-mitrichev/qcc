import { afterEach, describe, expect, it } from "vitest";

import type { Api } from "../../api/api";
import { AppStore, provideStore } from "../../state/store";
import { GENERAL_TAB, LAYOUT_TAB, SETTINGS, getSettingsTab, openSettings, selectSettingsTab, shownTab } from "./tabs";

function app(): AppStore {
  const api: Api = {
    call: (() => new Promise(() => {})) as Api["call"],
    onNotification: () => () => {},
    onDaemonState: () => () => {},
    daemonState: () => new Promise(() => {}),
  };
  const app = new AppStore(api, (run) => run());
  provideStore(app);
  return app;
}

describe("settings tabs", () => {
  afterEach(() => selectSettingsTab(GENERAL_TAB));

  it("open on the tab asked for", () => {
    const store = app();
    openSettings(LAYOUT_TAB);
    expect(store.getState().view).toBe(SETTINGS);
    expect(getSettingsTab()).toBe(LAYOUT_TAB);
  });

  it("open where they were left when no tab is asked for", () => {
    const store = app();
    selectSettingsTab("secrets");
    openSettings();
    expect(store.getState().view).toBe(SETTINGS);
    expect(getSettingsTab()).toBe("secrets");
  });

  it("fall back to the first tab when the remembered one is gone", () => {
    expect(shownTab("secrets", ["general", "secrets"])).toBe("secrets");
    expect(shownTab("secrets", ["general", "layout"])).toBe("general");
  });
});

import { describe, expect, it } from "vitest";

import { MORE_TAB, THREADS_TAB, activeTab, phoneTabs, showsTabs, tabPress } from "./phoneTabs";

const foot = ["automations", "mcp", "skills", "settings"];

describe("phone tabs", () => {
  it("give every screen a tab while five fit, Threads first", () => {
    expect(phoneTabs(foot)).toEqual({ shown: foot, more: [] });
    expect(phoneTabs([])).toEqual({ shown: [], more: [] });
  });

  it("put what does not fit behind More, keeping five places", () => {
    const tabs = phoneTabs([...foot, "plugin.view"]);
    expect(tabs).toEqual({ shown: ["automations", "mcp", "skills"], more: ["settings", "plugin.view"] });
    // Threads + three screens + More.
    expect(1 + tabs.shown.length + 1).toBe(5);
  });

  it("light the tab of what is on screen", () => {
    const tabs = phoneTabs([...foot, "plugin.view"]);
    expect(activeTab({ kind: "list" }, tabs)).toBe(THREADS_TAB);
    expect(activeTab({ kind: "view", id: "mcp" }, tabs)).toBe("mcp");
    expect(activeTab({ kind: "view", id: "plugin.view" }, tabs)).toBe(MORE_TAB);
    expect(activeTab({ kind: "view", id: "metrics" }, tabs)).toBeNull();
    expect(activeTab({ kind: "thread", id: "t" }, tabs)).toBeNull();
  });

  it("go to a tab, or back to its root and top when it is the one shown", () => {
    expect(tabPress("mcp", THREADS_TAB)).toEqual({ kind: "open", id: "mcp" });
    expect(tabPress("mcp", "mcp")).toEqual({ kind: "reset", id: "mcp" });
    expect(tabPress(THREADS_TAB, "mcp")).toEqual({ kind: "list" });
    expect(tabPress(THREADS_TAB, THREADS_TAB)).toEqual({ kind: "list-top" });
    expect(tabPress(MORE_TAB, MORE_TAB)).toEqual({ kind: "more" });
  });

  it("hide inside a thread only", () => {
    expect(showsTabs({ kind: "thread", id: "t" })).toBe(false);
    expect(showsTabs({ kind: "list" })).toBe(true);
    expect(showsTabs({ kind: "view", id: "mcp" })).toBe(true);
  });
});

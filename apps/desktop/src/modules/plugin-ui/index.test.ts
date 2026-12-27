import { describe, expect, it, vi } from "vitest";

import type { Thread, UiContributionsResult } from "../../api/protocol.gen";
import { blocksIn } from "../../state/blocks";
import { UiRegistry, blockApplies } from "../../ui/registry";
import { DEFAULT_VIEW_ICON, VIEW_ICONS } from "./icons";
import { contributionsModule } from "./index";

// The app's own window: a browser leaves out the views drawn from a plugin's web bundle.
const platform = vi.hoisted(() => ({ native: true }));
vi.mock("../../api/platform", () => platform);

const contributions: UiContributionsResult = {
  views: [
    { plugin: "notes", id: "all", title: "Notes", placement: "app", scope: "allThreads", providers: [] },
    { plugin: "provider-echo", id: "playground", title: "Echo", placement: "threadTab", scope: "ownThreads", providers: ["echo"] },
    { plugin: "notes", id: "thread", title: "Thread notes", placement: "threadTab", scope: "allThreads", icon: "no-such-icon", providers: [] },
    { plugin: "notes", id: "board", title: "Board", placement: "app", scope: "allThreads", web: "index.html", providers: [] },
    { plugin: "notes", id: "notes", title: "Notes", placement: "threadPanel", scope: "allThreads", icon: "message-square-code", providers: [] },
  ],
  items: [{ plugin: "provider-echo", kind: "provider-echo/card" }],
};

const thread = (provider: string) => ({ provider }) as Thread;

describe("plugin contributions", () => {
  it("leave out web views in a browser", () => {
    platform.native = false;
    try {
      const ui = new UiRegistry();
      ui.activate(contributionsModule(contributions));
      const views = blocksIn(ui.getSnapshot().blocks, {}, "views");
      expect(views.map((view) => view.id)).toEqual(["notes/all"]);
    } finally {
      platform.native = true;
    }
  });

  it("become blocks in the screens and the side panel", () => {
    const ui = new UiRegistry();
    ui.activate(contributionsModule(contributions));
    const { blocks, items } = ui.getSnapshot();
    const views = blocksIn(blocks, {}, "views");
    const sections = blocksIn(blocks, {}, "thread.panel");
    expect(views.map((view) => view.id)).toEqual(["notes/all", "notes/board"]);
    expect(sections.map((section) => section.id)).toEqual(["provider-echo/playground", "notes/thread", "notes/notes"]);
    // A tab over the conversation stays there for who has put it there.
    expect(blocksIn(blocks, { "notes/thread": { slot: "thread.tabs", order: 5 } }, "thread.tabs").map(({ id }) => id)).toEqual(["notes/thread"]);
    expect([...items.keys()]).toEqual(["extension:provider-echo/card"]);

    const shown = (provider: string) =>
      sections
        .filter((tab) => blockApplies(tab, { thread: thread(provider), timeline: undefined, provider: undefined, parent: undefined, children: [] }))
        .map((tab) => tab.id);
    expect(shown("echo")).toEqual(["provider-echo/playground", "notes/thread", "notes/notes"]);
    expect(shown("codex")).toEqual(["notes/thread", "notes/notes"]);
  });

  it("are drawn with the icon they name, or the default one", () => {
    const ui = new UiRegistry();
    ui.activate(contributionsModule(contributions));
    const icons = new Map(ui.getSnapshot().blocks.map((block) => [block.id, block.icon]));
    expect(icons.get("notes/notes")).toBe(VIEW_ICONS["message-square-code"]);
    expect(icons.get("notes/thread")).toBe(DEFAULT_VIEW_ICON);
    expect(icons.get("notes/all")).toBe(DEFAULT_VIEW_ICON);
  });

  it("are replaced as a whole when the plugins change", () => {
    const ui = new UiRegistry();
    ui.activate(contributionsModule(contributions));
    ui.activate(contributionsModule({ views: [], items: [] }));
    const { blocks, items } = ui.getSnapshot();
    expect([blocks.length, items.size]).toEqual([0, 0]);
  });
});

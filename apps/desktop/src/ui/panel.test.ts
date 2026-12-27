import { describe, expect, it } from "vitest";

import type { Layout } from "../state/blocks";
import { BLOCK_TAB, blockTab, open, pageTab, tabsOf } from "../state/openTabs";
import { offeredBlocks, shownTabs } from "./panel";
import type { Block, TabKind, ThreadBlock } from "./registry";

const block = (id: string, menu?: ThreadBlock["menu"]): Block => ({
  id,
  title: id,
  scope: "thread",
  placement: { slot: "thread.panel", order: 10 },
  menu,
  render: () => null,
});
const page: TabKind = { kind: "page", key: () => "1", title: () => "Page", render: () => null };

describe("the side panel's menu", () => {
  it("offers sections by their letters, and one that is linked to only to who has placed it", () => {
    const blocks = [block("Files", { letter: "F" }), block("Context", { linked: true })];
    const offered = (layout: Layout) => offeredBlocks(blocks, layout).map(({ title, letter }) => [title, letter]);
    expect(offered({})).toEqual([["Files", "F"]]);
    expect(offered({ Context: { slot: "thread.panel", order: 0 } })).toEqual([["Files", "F"], ["Context", "C"]]);
  });
});

describe("the side panel's tabs", () => {
  const tabs = tabsOf(open(open(open({}, "t", blockTab("Files")), "t", pageTab("1")), "t", blockTab("gone")), "t").open;
  const shown = (kinds: TabKind[], layout: Layout = {}) =>
    shownTabs(tabs, new Map(kinds.map((kind) => [kind.kind, kind])), [block("Files")], layout, "t").map(({ title }) => title);

  it("are those somebody draws", () => {
    expect(tabs[0]!.kind).toBe(BLOCK_TAB);
    expect(shown([page])).toEqual(["Files", "Page"]);
    // A plugin's section, before the plugin is read, or after it is turned off.
    expect(shown([])).toEqual(["Files"]);
  });

  it("leave out what stands elsewhere now", () => {
    expect(shown([{ ...page, hidden: () => true }])).toEqual(["Files"]);
    expect(shown([page], { Files: { slot: "thread.panel", order: -10 } })).toEqual(["Page"]);
    expect(shown([page], { Files: { slot: "thread.tabs", order: 0 } })).toEqual(["Page"]);
    // Hidden, but opened by a link.
    expect(shown([page], { Files: { slot: null, order: 0 } })).toEqual(["Files", "Page"]);
  });
});

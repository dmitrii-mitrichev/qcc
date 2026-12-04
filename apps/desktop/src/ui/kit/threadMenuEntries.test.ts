import { describe, expect, it } from "vitest";

import type { ThreadMenuItem } from "../registry";
import { threadMenuEntries } from "./threadMenuEntries";

const item = (id: string, submenu?: string): ThreadMenuItem => ({ id, title: id, order: 0, submenu, run: () => {} });

describe("thread menu entries", () => {
  it("gathers a submenu's items where the first of them stands", () => {
    const entries = threadMenuEntries([item("open"), item("a1", "A"), item("copy"), item("a2", "A"), item("b1", "B")]);
    expect(
      entries.map((entry) =>
        entry.kind === "item" ? entry.item.id : `${entry.title}: ${entry.items.map((it) => it.id).join(",")}`,
      ),
    ).toEqual(["open", "A: a1,a2", "copy", "B: b1"]);
  });
});

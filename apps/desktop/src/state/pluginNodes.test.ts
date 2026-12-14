import { describe, expect, it } from "vitest";

import { byDay, dayHeading, dayLabel, diffLines, openSplit } from "./pluginNodes";

describe("diff lines", () => {
  it("keep the lines both texts start and end with and mark the rest", () => {
    expect(diffLines("a\nold\nz", "a\nnew\nnewer\nz")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "old" },
      { kind: "added", text: "new" },
      { kind: "added", text: "newer" },
      { kind: "same", text: "z" },
    ]);
  });

  it("take a text that only grew or only shrank, and an empty one", () => {
    expect(diffLines("a", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "added", text: "b" },
    ]);
    expect(diffLines("a\na", "a")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "a" },
    ]);
    expect(diffLines("", "new")).toEqual([{ kind: "added", text: "new" }]);
    expect(diffLines("same", "same")).toEqual([{ kind: "same", text: "same" }]);
  });
});

describe("days", () => {
  const now = new Date(2026, 11, 13, 15, 0).getTime();

  it("are named relative to today", () => {
    expect(dayLabel(new Date(2026, 11, 13, 0, 5).getTime(), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 11, 12, 23, 55).getTime(), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 11, 11).getTime(), now)).toMatch(/11/);
    expect(dayLabel(new Date(2025, 11, 11).getTime(), now)).toMatch(/2025/);
    expect(dayHeading(new Date(2026, 11, 13, 9).getTime(), now)).toMatch(/^Today · /);
    expect(dayHeading(new Date(2026, 11, 10).getTime(), now)).not.toMatch(/·/);
  });

  it("cut a list where the day changes, keeping items without a time in the day before", () => {
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
    const items = [at(13, 11), at(13, 9), -1, at(11, 16), at(10, 15)];
    const days = byDay(items, (item) => (item < 0 ? null : item));
    expect(days.map((day) => day.items.length)).toEqual([3, 1, 1]);
    expect(byDay([-1], () => null)).toEqual([{ day: null, items: [-1] }]);
  });
});

describe("open split", () => {
  it("is the first split with a detail, however deep", () => {
    const open = { type: "split", master: { type: "text" }, detail: { type: "text", text: "detail" } };
    const tree = { type: "stack", children: [{ type: "split", master: { type: "list" } }, { type: "row", children: [open] }] };
    expect(openSplit(tree, 12)).toBe(open);
    expect(openSplit({ type: "stack", children: [{ type: "split", master: { type: "list" } }] }, 12)).toBeNull();
    expect(openSplit({ type: "stack", children: [{ type: "row", children: [open] }] }, 1)).toBeNull();
    expect(openSplit(null, 12)).toBeNull();
  });
});

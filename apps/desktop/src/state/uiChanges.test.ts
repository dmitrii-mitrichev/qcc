import { describe, expect, it } from "vitest";

import { noteUiChange, uiChangeCount } from "./uiChanges";

describe("plugin view changes", () => {
  it("count per view and per thread's copy", () => {
    let changes = noteUiChange({}, { plugin: "notes", view: "notes", thread_id: "thr_1" });
    expect(uiChangeCount(changes, "notes", "notes", "thr_1")).toBe(1);
    expect(uiChangeCount(changes, "notes", "notes", "thr_2")).toBe(0);
    changes = noteUiChange(changes, { plugin: "notes", view: "notes" });
    expect(uiChangeCount(changes, "notes", "notes", "thr_1")).toBe(2);
    expect(uiChangeCount(changes, "notes", "notes", "thr_2")).toBe(1);
    expect(uiChangeCount(changes, "notes", "notes")).toBe(1);
    expect(uiChangeCount(changes, "other", "notes", "thr_1")).toBe(0);
  });
});

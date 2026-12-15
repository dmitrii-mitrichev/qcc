import { describe, expect, it } from "vitest";

import type { Thread } from "../api/protocol.gen";
import { resumeLine, resumesAfterLimit, waitsForReset } from "./resume";

const thread = (extra: Partial<Thread>) => ({ archived: false, ...extra }) as Thread;

describe("resume after a usage limit", () => {
  it("shows a wait only while the thread has one", () => {
    expect(waitsForReset(thread({}))).toBe(false);
    expect(waitsForReset(thread({ pending_resume: { at: 1, window: "5-hour" } }))).toBe(true);
    expect(waitsForReset(thread({ archived: true, pending_resume: { at: 1, window: "5-hour" } }))).toBe(false);
  });

  it("names the window in the line", () => {
    const line = resumeLine(thread({ pending_resume: { at: Date.now() + 60_000, window: "Weekly" } }));
    expect(line).toMatch(/^Waiting for the Weekly limit to reset; continues at /);
    expect(resumeLine(thread({}))).toBe("");
  });

  it("lets the thread's own choice win over the setting", () => {
    expect(resumesAfterLimit(thread({}), undefined)).toBe(false);
    expect(resumesAfterLimit(thread({}), true)).toBe(true);
    expect(resumesAfterLimit(thread({ auto_resume: false }), true)).toBe(false);
    expect(resumesAfterLimit(thread({ auto_resume: true }), false)).toBe(true);
  });
});

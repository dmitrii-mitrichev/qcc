import { describe, expect, it, vi } from "vitest";

import { FileExistence } from "./fileExistence";

describe("file existence", () => {
  it("asks about the paths of a moment in one request per thread and keeps the answers", async () => {
    vi.useFakeTimers();
    const calls: [string, readonly string[]][] = [];
    const existence = new FileExistence(async (threadId, paths) => {
      calls.push([threadId, paths]);
      return paths.filter((path) => path !== "gone.rs").map((path) => ({ path, dir: path === "src" }));
    });
    let heard = 0;
    existence.subscribe(() => heard++);

    existence.want("t1", "a.rs");
    existence.want("t1", "gone.rs");
    existence.want("t1", "a.rs");
    existence.want("t1", "src");
    existence.want("t2", "b.rs");
    expect(existence.get("t1", "a.rs")).toBeUndefined();
    await vi.runAllTimersAsync();

    expect(calls).toEqual([
      ["t1", ["a.rs", "gone.rs", "src"]],
      ["t2", ["b.rs"]],
    ]);
    expect(existence.get("t1", "a.rs")).toBe("file");
    expect(existence.get("t1", "src")).toBe("dir");
    expect(existence.get("t1", "gone.rs")).toBe("missing");
    expect(existence.get("t2", "a.rs")).toBeUndefined();
    expect(heard).toBe(2);

    // Known: not asked again.
    existence.want("t1", "a.rs");
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(2);

    // What was missing is asked again once forgotten; what was there is kept.
    existence.forget("t1");
    expect(existence.get("t1", "gone.rs")).toBeUndefined();
    expect(existence.get("t1", "a.rs")).toBe("file");
    existence.want("t1", "gone.rs");
    await vi.runAllTimersAsync();
    expect(calls.at(-1)).toEqual(["t1", ["gone.rs"]]);
    vi.useRealTimers();
  });

  it("asks again after a failed request", async () => {
    vi.useFakeTimers();
    let fail = true;
    const existence = new FileExistence(async (_, paths) => {
      if (fail) throw new Error("down");
      return paths.map((path) => ({ path }));
    });
    existence.want("t1", "a.rs");
    await vi.runAllTimersAsync();
    expect(existence.get("t1", "a.rs")).toBeUndefined();
    fail = false;
    existence.want("t1", "a.rs");
    await vi.runAllTimersAsync();
    expect(existence.get("t1", "a.rs")).toBe("file");
    vi.useRealTimers();
  });
});

import { describe, expect, it } from "vitest";

import { softBreakParts } from "./softBreaks";

describe("softBreakParts", () => {
  it("cuts a path after each separator", () => {
    expect(softBreakParts("~/.codex/memories/raw_memories.md")).toEqual([
      "~/.",
      "codex/",
      "memories/",
      "raw_",
      "memories.",
      "md",
    ]);
  });

  it("keeps a run of separators together and never cuts at the end", () => {
    expect(softBreakParts("a::b/")).toEqual(["a::", "b/"]);
    expect(softBreakParts("../x")).toEqual(["../", "x"]);
  });

  it("leaves a plain word whole", () => {
    expect(softBreakParts("MEMORY")).toEqual(["MEMORY"]);
    expect(softBreakParts("")).toEqual([""]);
  });
});

describe("softBreakParts on long pieces", () => {
  it("cuts a piece with no separators into pieces of the longest length", () => {
    const hash = "0123456789abcdef".repeat(3);
    expect(softBreakParts(`x/${hash}`)).toEqual(["x/", hash.slice(0, 20), hash.slice(20, 40), hash.slice(40)]);
  });
});

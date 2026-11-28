import { describe, expect, it } from "vitest";

import { filePosition } from "./position";

describe("filePosition", () => {
  const lines = ["fn main() {", "  let ü = größe();", "}"];

  it("is the last click, its column counted in characters from 1", () => {
    expect(filePosition({ path: "a.rs", line: 3 }, lines, { line: 2, column: 10 }, { first: 1, last: 3 })).toEqual({
      path: "a.rs",
      line: 2,
      column: 11,
    });
  });

  it("is the line asked for while it is in view, else the middle of the view", () => {
    const asked = { path: "a.rs", line: 40, column: 3 };
    expect(filePosition(asked, lines, null, { first: 20, last: 60 })).toBe(asked);
    expect(filePosition(asked, lines, null, { first: 100, last: 140 })).toEqual({ path: "a.rs", line: 120 });
    expect(filePosition({ path: "a.rs" }, lines, null, { first: 1, last: 30 })).toEqual({ path: "a.rs", line: 16 });
  });

  it("is the file as asked for when no lines are drawn", () => {
    expect(filePosition({ path: "a.md" }, lines, null, null)).toEqual({ path: "a.md" });
  });
});

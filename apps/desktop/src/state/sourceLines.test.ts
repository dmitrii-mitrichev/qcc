import { describe, expect, it } from "vitest";

import { parseDiff } from "./diff";
import { diffLines, fileLines, splitLines } from "./sourceLines";

describe("splitLines", () => {
  it("does not count a final line end as a line", () => {
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("")).toEqual([""]);
  });
});

describe("fileLines", () => {
  it("numbers lines of the file as it is now", () => {
    const source = fileLines(["a", "b"]);
    expect(source.origin(2)).toEqual({ newLine: 2 });
    expect(source.origin(3)).toBeNull();
  });
});

describe("diffLines", () => {
  const file = parseDiff(
    ["--- a/x.ts", "+++ b/x.ts", "@@ -4,2 +4,2 @@ function f()", " keep", "-old", "+new", "\\ No newline at end of file"].join(
      "\n",
    ),
  )[0]!;

  it("has a line for each line drawn, hunk headers and notes empty", () => {
    expect(diffLines(file).lines).toEqual(["", "keep", "old", "new", ""]);
  });

  it("says where each line stands on either side", () => {
    const { origin } = diffLines(file);
    expect(origin(1)).toBeNull();
    expect(origin(2)).toEqual({ change: "context", oldLine: 4, newLine: 4 });
    expect(origin(3)).toEqual({ change: "del", oldLine: 5 });
    expect(origin(4)).toEqual({ change: "add", newLine: 5 });
    expect(origin(5)).toBeNull();
  });

  it("is kept per parsed file", () => {
    expect(diffLines(file)).toBe(diffLines(file));
  });
});

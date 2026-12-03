import { describe, expect, it } from "vitest";

import { findQuote, visibleLength } from "./noteAnchor";

/** The text an anchor covers, read back from the pieces. */
function covered(pieces: readonly string[], quote: string, near?: number): string | null {
  const anchor = findQuote(pieces, quote, near);
  if (!anchor) return null;
  const { start, end } = anchor;
  if (start.piece === end.piece) return pieces[start.piece]!.slice(start.offset, end.offset);
  return [
    pieces[start.piece]!.slice(start.offset),
    ...pieces.slice(start.piece + 1, end.piece),
    pieces[end.piece]!.slice(0, end.offset),
  ].join("|");
}

describe("findQuote", () => {
  it("finds a quote inside one piece", () => {
    expect(findQuote(["use a mutex around the cache"], "mutex around")).toEqual({
      start: { piece: 0, offset: 6 },
      end: { piece: 0, offset: 18 },
    });
  });

  it("finds a selection that crosses formatting", () => {
    // `use a **mutex** around the `cache``: bold and code split the text into nodes.
    const pieces = ["use a ", "mutex", " around the ", "cache", "."];
    expect(covered(pieces, "a mutex around the cache")).toBe("a |mutex| around the |cache");
  });

  it("ignores the line breaks a selection reads between blocks", () => {
    // Two list items: the nodes have no break between them, the selection does.
    const pieces = ["\n", "first item", "\n", "second item", "\n"];
    expect(covered(pieces, "item\nsecond")).toBe("item|\n|second");
  });

  it("ignores indentation and breaks the rendered text keeps", () => {
    const pieces = ["fn main() {\n    run();\n}"];
    expect(covered(pieces, "{ run(); }")).toBe("{\n    run();\n}");
  });

  it("treats a non-breaking space as a space", () => {
    expect(covered(["one two"], "one two")).toBe("one two");
  });

  it("takes the first occurrence without a hint", () => {
    expect(findQuote(["ab ab ab"], "ab")?.start).toEqual({ piece: 0, offset: 0 });
  });

  it("takes the occurrence nearest the hint", () => {
    // Visible characters: a b a b a b; the third `ab` starts at 4.
    expect(findQuote(["ab ab ab"], "ab", 4)?.start).toEqual({ piece: 0, offset: 6 });
    expect(findQuote(["ab ab ab"], "ab", 3)?.start).toEqual({ piece: 0, offset: 3 });
  });

  it("is null for a quote that is not there", () => {
    expect(findQuote(["use a mutex"], "use a channel")).toBeNull();
  });

  it("is null for a quote that says nothing", () => {
    expect(findQuote(["text"], " \n ")).toBeNull();
  });

  it("does not let a match end past the last piece", () => {
    expect(findQuote(["abc"], "abcd")).toBeNull();
  });

  it("keeps characters outside the basic plane whole", () => {
    expect(covered(["say 👋 there"], "👋 there")).toBe("👋 there");
  });
});

describe("visibleLength", () => {
  it("counts what is not whitespace", () => {
    expect(visibleLength(" a b\n\tc ")).toBe(3);
  });

  it("counts as the anchor's offsets count", () => {
    expect(visibleLength("👋")).toBe(2);
  });
});

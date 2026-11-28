import { describe, expect, it } from "vitest";

import { findWord, pieces, wordAt, wordChars } from "./sourceText";

const plain = wordChars(null);

describe("wordAt", () => {
  it("finds the word the caret is in or just after", () => {
    const line = "let fooBar = baz_1(x);";
    expect(wordAt(line, 4, plain)).toEqual({ text: "fooBar", start: 4, end: 10 });
    expect(wordAt(line, 7, plain)?.text).toBe("fooBar");
    // After the last letter, before the space.
    expect(wordAt(line, 10, plain)?.text).toBe("fooBar");
    expect(wordAt(line, 13, plain)?.text).toBe("baz_1");
  });

  it("is null on space and punctuation", () => {
    expect(wordAt("a  = b", 2, plain)).toBeNull();
    expect(wordAt("(( ))", 1, plain)).toBeNull();
    expect(wordAt("", 0, plain)).toBeNull();
  });

  it("takes letters of any script, marks and pairs of surrogates", () => {
    expect(wordAt("пусть имя = 1", 7, plain)?.text).toBe("имя");
    expect(wordAt("x é y", 2, plain)?.text).toBe("é");
    expect(wordAt("a 𝒳yz b", 3, plain)?.text).toBe("𝒳yz");
  });

  it("counts $ and - only where names have them", () => {
    expect(wordAt("const $el = 1", 7, wordChars("javascript"))?.text).toBe("$el");
    expect(wordAt("echo $HOME", 7, wordChars("bash"))?.text).toBe("HOME");
    expect(wordAt("font-size: 1px", 2, wordChars("css"))?.text).toBe("font-size");
    expect(wordAt("a - b", 2, wordChars("rust"))).toBeNull();
  });
});

describe("findWord", () => {
  it("finds whole words, case kept", () => {
    const lines = ["foo(foo_bar, Foo, foo)", "", "  foofoo foo"];
    expect(findWord(lines, "foo", plain)).toEqual([
      { line: 1, start: 0, end: 3 },
      { line: 1, start: 18, end: 21 },
      { line: 3, start: 9, end: 12 },
    ]);
  });

  it("finds a word inside a run of the same letters", () => {
    expect(findWord(["aa a aaa a"], "a", plain)).toEqual([
      { line: 1, start: 3, end: 4 },
      { line: 1, start: 9, end: 10 },
    ]);
  });

  it("does not take part of a word in another script", () => {
    expect(findWord(["имяx имя"], "имя", plain)).toEqual([{ line: 1, start: 5, end: 8 }]);
  });

  it("knows the language's word characters", () => {
    const js = wordChars("javascript");
    expect(findWord(["$el el"], "el", js)).toEqual([{ line: 1, start: 4, end: 6 }]);
  });
});

describe("pieces", () => {
  it("keeps tokens whole without marks", () => {
    const tokens = [{ content: "let", style: "k" }, { content: " x" }];
    expect(pieces(tokens, [])).toEqual([
      { text: "let", style: "k", marks: [] },
      { text: " x", style: undefined, marks: [] },
    ]);
  });

  it("cuts tokens at the edges of marks", () => {
    const tokens = [{ content: "foo.bar", style: "a" }, { content: "(baz)", style: "b" }];
    expect(pieces(tokens, [{ start: 4, end: 9, className: "m" }])).toEqual([
      { text: "foo.", style: "a", marks: [] },
      { text: "bar", style: "a", marks: ["m"] },
      { text: "(b", style: "b", marks: ["m"] },
      { text: "az)", style: "b", marks: [] },
    ]);
  });

  it("marks a plain line, with overlapping marks", () => {
    expect(
      pieces([{ content: "abcdef" }], [
        { start: 1, end: 4, className: "x" },
        { start: 3, end: 5, className: "y" },
      ]).map(({ text, marks }) => [text, marks]),
    ).toEqual([
      ["a", []],
      ["bc", ["x"]],
      ["d", ["x", "y"]],
      ["e", ["y"]],
      ["f", []],
    ]);
  });

  it("ignores empty marks and marks past the end", () => {
    expect(
      pieces([{ content: "ab" }], [
        { start: 1, end: 1, className: "e" },
        { start: 1, end: 9, className: "m" },
      ]).map(({ text, marks }) => [text, marks]),
    ).toEqual([
      ["a", []],
      ["b", ["m"]],
    ]);
  });
});
